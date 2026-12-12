use crate::capture::{
    capture_rect_rgba_scaled, capture_window_or_rect_rgba_scaled, encode_rgba_for_storage,
    get_cursor_position, get_window_rect_live, window_info_at_point, PhysicalRect,
    DEFAULT_MAX_CAPTURE_WIDTH,
};
use crate::input_hook::{now_millis, InputHookHandle, MouseButtonKind, RawInputEvent};
use crate::ocr::{
    blur_rgba_regions_in_place, detect_pii_types_in_text, enqueue_step_ocr, RedactionBox,
};
use crate::overlay::{close_hud_window, open_hud_window};
use crate::tray::show_main_window;
use crate::uia::{
    detect_local_contour_rect, is_editable_control_type, normalize_uia_control_rect,
    query_element_at_point, query_focused_element, suggest_scale_for_nrect, NormalizedRect,
    TargetRectSource,
};
use crate::video_capture::{
    resolve_ffmpeg_binary, run_continuous_video_worker, VideoClipFinish, VideoWorkerMsg,
};
use crate::AppState;
use crossbeam_channel::{bounded, Receiver, Sender};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use tauri::{AppHandle, Emitter, Manager};

pub const MAX_STEPS: usize = 40;
const DOUBLE_CLICK_MS: u64 = 320;
const DOUBLE_CLICK_RADIUS_PX: i32 = 6;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RecordingStatus {
    Idle,
    Selecting,
    Recording,
    Paused,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum CaptureTarget {
    Window {
        hwnd: u64,
        pid: u32,
        title: String,
        #[serde(rename = "appName")]
        app_name: String,
        rect: PhysicalRect,
    },
    Region {
        rect: PhysicalRect,
    },
    Display {
        id: String,
        name: String,
        rect: PhysicalRect,
    },
}

impl CaptureTarget {
    pub fn mode_str(&self) -> &'static str {
        match self {
            CaptureTarget::Window { .. } => "window",
            CaptureTarget::Region { .. } => "region",
            CaptureTarget::Display { .. } => "display",
        }
    }

    pub fn initial_rect(&self) -> PhysicalRect {
        match self {
            CaptureTarget::Window { rect, .. }
            | CaptureTarget::Region { rect }
            | CaptureTarget::Display { rect, .. } => *rect,
        }
    }

    pub fn live_rect(&self) -> PhysicalRect {
        match self {
            CaptureTarget::Window { hwnd, rect, .. } => get_window_rect_live(*hwnd).unwrap_or(*rect),
            CaptureTarget::Region { rect } | CaptureTarget::Display { rect, .. } => *rect,
        }
    }

    pub fn default_title(&self) -> String {
        match self {
            CaptureTarget::Window {
                title, app_name, ..
            } => {
                if !title.trim().is_empty() {
                    title.trim().chars().take(80).collect()
                } else if !app_name.trim().is_empty() {
                    format!("{app_name} Tutorial")
                } else {
                    "Desktop Tutorial".to_string()
                }
            }
            CaptureTarget::Region { rect } => {
                format!("Screen Region ({}×{})", rect.width, rect.height)
            }
            CaptureTarget::Display { name, .. } => {
                if !name.trim().is_empty() {
                    name.trim().chars().take(80).collect()
                } else {
                    "Full Screen Tutorial".to_string()
                }
            }
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingSnapshot {
    pub status: RecordingStatus,
    pub recording: bool,
    pub paused: bool,
    pub session_id: Option<String>,
    pub step_count: usize,
    pub initial_step_count: usize,
    pub max_steps: usize,
    pub capture_mode: Option<String>,
    pub message: String,
    pub can_retry: bool,
}

impl Default for RecordingSnapshot {
    fn default() -> Self {
        Self {
            status: RecordingStatus::Idle,
            recording: false,
            paused: false,
            session_id: None,
            step_count: 0,
            initial_step_count: 0,
            max_steps: MAX_STEPS,
            capture_mode: None,
            message: String::new(),
            can_retry: false,
        }
    }
}

enum WorkerMsg {
    Input(RawInputEvent),
    CaptureResult,
    UndoLast,
    RetrySave,
    Stop,
}

#[derive(Clone)]
enum PendingSave {
    Capture { step: Value, data_url: String, width: u32, height: u32 },
    DoubleClick(usize),
    Undo,
}

enum ActiveWorkerKind {
    Steps {
        worker_tx: Sender<WorkerMsg>,
        worker_join: Option<JoinHandle<usize>>,
    },
    Video {
        worker_tx: Sender<VideoWorkerMsg>,
        worker_join: Option<JoinHandle<Result<Option<VideoClipFinish>, String>>>,
    },
}

struct ActiveRecording {
    session_id: String,
    capture_mode: String,
    paused: Arc<AtomicBool>,
    step_count: Arc<AtomicUsize>,
    initial_step_count: usize,
    continuing: bool,
    hook: Option<InputHookHandle>,
    worker: ActiveWorkerKind,
}

struct PendingMicroFrame {
    time_ms: u64,
    data_url: String,
}

struct ActiveInputSession {
    step_id: String,
    app_name: String,
    control_name: String,
    nrect: Option<NormalizedRect>,
    is_password: bool,
    initial_value: Option<String>,
    started_ms: u64,
    last_micro_ms: u64,
    last_micro_fp: u64,
    key_count: u32,
    computed_style: Value,
    micro_frames: Vec<PendingMicroFrame>,
}

const MAX_MICRO_FRAMES: usize = 10;
const MICRO_FRAME_INTERVAL_MS: u64 = 240;

/// Estimates light/dark background & text colors around a captured input control box.
pub fn estimate_input_computed_style(
    rgba: &[u8],
    width: u32,
    height: u32,
    nrect: Option<NormalizedRect>,
) -> Value {
    let mut bg = "#ffffff".to_string();
    let mut fg = "#0f172a".to_string();
    let mut font_size_px = 15.0;
    if let Some(nr) = nrect {
        let box_h = (nr.h * height as f64).max(16.0);
        font_size_px = (box_h * 0.44).clamp(12.0, 26.0).round();
        let sx = (((nr.x + nr.w * 0.12) * width as f64).round() as usize)
            .min(width.saturating_sub(1) as usize);
        let sy = (((nr.y + nr.h * 0.5) * height as f64).round() as usize)
            .min(height.saturating_sub(1) as usize);
        let idx = (sy * width as usize + sx) * 4;
        if idx + 3 < rgba.len() {
            let (r, g, b) = (rgba[idx], rgba[idx + 1], rgba[idx + 2]);
            bg = format!("#{r:02x}{g:02x}{b:02x}");
            let luma = 0.299 * r as f64 + 0.587 * g as f64 + 0.114 * b as f64;
            fg = if luma < 128.0 {
                "#f8fafc".to_string()
            } else {
                "#0f172a".to_string()
            };
        }
    }
    json!({
        "fontFamily": "system-ui, sans-serif",
        "fontSizePx": font_size_px,
        "fontWeight": 400,
        "color": fg,
        "backgroundColor": bg,
        "paddingPx": [6, 10, 6, 10],
        "textAlign": "left",
        "lineHeightPx": (font_size_px * 1.45).round(),
    })
}

/// Builds a Schema v4 `input` payload from UIA `ValuePattern` or sparse micro-frame fallback.
/// Returns `(input_json, is_sensitive)`. Password fields and PII matches are ALWAYS masked
/// and stripped of unredacted micro-frames.
pub fn build_desktop_input_payload(
    initial_value: Option<&str>,
    final_value: Option<&str>,
    is_password: bool,
    key_count: u32,
    duration_ms: u64,
    computed_style: Value,
    micro_frames: Vec<Value>,
    micro_rect: Option<NormalizedRect>,
) -> (Value, bool) {
    let initial = initial_value.unwrap_or("").trim();
    let final_str = final_value.unwrap_or("").trim();
    let has_pii = !detect_pii_types_in_text(final_str).is_empty()
        || !detect_pii_types_in_text(initial).is_empty();
    let sensitive = is_password || has_pii;

    let final_chars = final_str.chars().count();
    let char_count = if final_chars > 0 {
        final_chars
    } else {
        key_count.max(1) as usize
    };
    let char_delay_ms = if char_count > 0 && duration_ms > 0 {
        ((duration_ms as f64) / (char_count as f64)).round().clamp(28.0, 140.0) as u64
    } else {
        62
    };
    let micro_rect_json = micro_rect.map(|r| {
        json!({ "x": r.x, "y": r.y, "w": r.w, "h": r.h })
    });

    if sensitive {
        let mask_len = char_count.clamp(1, 16);
        return (
            json!({
                "renderMode": "style-typewriter",
                "typedText": "•".repeat(mask_len),
                "initialText": "",
                "masked": true,
                "edited": false,
                "multiline": false,
                "capturedDurationMs": duration_ms.min(300_000),
                "microRect": micro_rect_json.unwrap_or(Value::Null),
                "charCount": mask_len,
                "charDelayMs": char_delay_ms,
                "jitterRatio": 0.25,
                "caretColor": computed_style.get("color").and_then(Value::as_str).unwrap_or("#0f172a"),
                "computedStyle": computed_style,
                "microFrames": [],
            }),
            true,
        );
    }

    let uia_changed = !final_str.is_empty() && final_str != initial;
    let use_micro_clip = !uia_changed && !micro_frames.is_empty();
    let render_mode = if use_micro_clip {
        "micro-clip"
    } else {
        "style-typewriter"
    };
    let typed_text = if !final_str.is_empty() {
        final_str.to_string()
    } else {
        String::new()
    };

    (
        json!({
            "renderMode": render_mode,
            "typedText": typed_text,
            "initialText": initial,
            "masked": false,
            "edited": false,
            "multiline": typed_text.contains('\n'),
            "capturedDurationMs": duration_ms.min(300_000),
            "microRect": micro_rect_json.unwrap_or(Value::Null),
            "charCount": char_count,
            "charDelayMs": char_delay_ms,
            "jitterRatio": 0.25,
            "caretColor": computed_style.get("color").and_then(Value::as_str).unwrap_or("#0f172a"),
            "computedStyle": computed_style,
            "microFrames": if use_micro_clip { micro_frames } else { Vec::new() },
        }),
        false,
    )
}

struct LastClick {
    x: i32,
    y: i32,
    timestamp_ms: u64,
    step_index: usize,
    fingerprint: u64,
}

/// Fast 64-bit sampled frame fingerprint used to skip duplicate rapid clicks on unchanged frames.
pub fn frame_fingerprint(rgba: &[u8], width: u32, height: u32) -> u64 {
    let total_px = (width as usize).saturating_mul(height as usize);
    if total_px == 0 || rgba.len() < total_px * 4 {
        return 0;
    }
    let step = (total_px / 256).max(1);
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let mut idx = 0usize;
    while idx < total_px {
        let base = idx * 4;
        // Quantize to upper 5 bits per channel to tolerate sub-pixel cursor/antialiasing noise.
        let q = (((rgba[base] >> 3) as u64) << 10)
            | (((rgba[base + 1] >> 3) as u64) << 5)
            | ((rgba[base + 2] >> 3) as u64);
        hash ^= q;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        idx += step;
    }
    hash
}

pub struct RecordingController {
    active: Mutex<Option<ActiveRecording>>,
    pending_save: Mutex<Option<PendingSave>>,
    storage_error: Mutex<String>,
    pending_intent: Mutex<Option<Value>>,
}

impl Default for RecordingController {
    fn default() -> Self {
        Self {
            active: Mutex::new(None),
            pending_save: Mutex::new(None),
            storage_error: Mutex::new(String::new()),
            pending_intent: Mutex::new(None),
        }
    }
}

fn make_id(prefix: &str, counter: usize) -> String {
    let ts = now_millis();
    format!("{prefix}_{ts:x}_{counter:02}")
}

fn friendly_app_label(app_name: &str) -> String {
    let trimmed = app_name.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    trimmed
        .strip_suffix(".exe")
        .or_else(|| trimmed.strip_suffix(".EXE"))
        .unwrap_or(trimmed)
        .to_string()
}

fn build_step_label(
    kind: &str,
    app_name: &str,
    control_name: Option<&str>,
    keystroke_display: Option<&str>,
) -> String {
    let app = friendly_app_label(app_name);
    let ctrl = control_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(48).collect::<String>());
    match kind {
        "right-click" => {
            if let Some(c) = ctrl {
                format!("Right-click \"{c}\"")
            } else if app.is_empty() {
                "Right-click".to_string()
            } else {
                format!("Right-click in {app}")
            }
        }
        "double-click" => {
            if let Some(c) = ctrl {
                format!("Double-click \"{c}\"")
            } else if app.is_empty() {
                "Double-click".to_string()
            } else {
                format!("Double-click in {app}")
            }
        }
        "shortcut" => {
            let keys = keystroke_display.unwrap_or("Shortcut");
            if app.is_empty() {
                format!("Press {keys}")
            } else {
                format!("Press {keys} in {app}")
            }
        }
        "input" => {
            if app.is_empty() {
                "Confirm input (Enter)".to_string()
            } else {
                format!("Confirm input in {app} (Enter)")
            }
        }
        "result" => "Result overview".to_string(),
        _ => {
            if let Some(c) = ctrl {
                format!("Click \"{c}\"")
            } else if app.is_empty() {
                "Click".to_string()
            } else {
                format!("Click in {app}")
            }
        }
    }
}

fn read_auto_redact_enabled(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    let Ok(ws) = state.workspace.lock() else {
        return true;
    };
    ws.get_settings()
        .ok()
        .and_then(|s| s.get("autoRedact").and_then(Value::as_bool))
        .unwrap_or(true)
}

fn apply_recording_style(session: &mut Value, settings: &Value) {
    let preset = settings["workflowPreset"].as_str().unwrap_or("product");
    if !["product", "tutorial", "article"].contains(&preset) { return; }
    session["workflowPreset"] = json!(preset);
    let style = &settings["workflowStyle"];
    if let Some(motion) = style["motion"].as_str().filter(|v| ["smooth", "spring", "glide", "snap", "linear"].contains(v)) {
        session["motion"] = json!(motion);
    }
    if let Some(stage) = style["stageStyle"].as_str().filter(|v| ["framed", "bleed"].contains(v)) {
        session["stageStyle"] = json!(stage);
    }
    if style["director"].is_object() { session["director"] = style["director"].clone(); }
}

fn validate_recording_target(session: &Value, options: &Value) -> Result<(), String> {
    let retake = options.get("retakeTarget").filter(|value| !value.is_null());
    let id = options["resumeProjectId"].as_str().or_else(|| retake.and_then(|target| target["sessionId"].as_str())).ok_or("Recording target is missing")?;
    let base = retake.map(|target| &target["base"]).unwrap_or(&options["resumeBase"]);
    if session["id"].as_str() != Some(id) || !session["historyOf"].is_null()
        || session["archivedAt"].as_u64().unwrap_or(0) > 0
        || !base.is_object() || session["revisionId"] != base["revisionId"]
        || session["updatedAt"].as_u64() != base["updatedAt"].as_u64() {
        return Err("The local project changed. Reopen it and try again.".into());
    }
    let steps = session["steps"].as_array().ok_or("Project is missing steps")?;
    if steps.iter().any(|step| step["ocrStatus"].as_str() == Some("pending")) {
        return Err("Wait for screenshot review to finish.".into());
    }
    if let Some(target) = retake {
        let step_id = target["stepId"].as_str().ok_or("Retake step is missing")?;
        if !steps.iter().any(|step| step["id"].as_str() == Some(step_id)) { return Err("Retake step is missing".into()); }
    } else if steps.len() >= MAX_STEPS { return Err("A project can contain up to 40 steps.".into()); }
    Ok(())
}

fn continued_project(mut session: Value) -> Value {
    let mut ancestors = session["ancestors"].as_array().cloned().unwrap_or_default();
    if session["revisionId"].is_string() && !ancestors.contains(&session["revisionId"]) { ancestors.push(session["revisionId"].clone()); }
    if ancestors.len() > 2048 { ancestors.drain(..ancestors.len() - 2048); }
    session["ancestors"] = json!(ancestors);
    session["revisionId"] = json!(make_id("revision", 1));
    if session["projectId"].is_null() { session["projectId"] = session["id"].clone(); }
    session["updatedAt"] = json!(now_millis().max(session["updatedAt"].as_u64().unwrap_or(0).saturating_add(1)));
    session["recordingState"] = json!("recording");
    session
}

/// Appends a captured step to the latest persisted session under the workspace lock so
/// background OCR updates on earlier steps are never overwritten by a stale in-memory copy.
fn persist_appended_step(
    app: &AppHandle,
    session_id: &str,
    fallback_session: &mut Value,
    step: Value,
    out_w: u32,
    out_h: u32,
    data_url: &str,
) -> Option<(usize, usize)> {
    let result = (|| -> Result<(Value, usize, usize), String> {
        let state = app.state::<AppState>();
        let ws = state.workspace.lock().map_err(|e| e.to_string())?;
        ws.save_capture_step(session_id, step.clone(), data_url, out_w, out_h)
    })();
    match result {
        Ok((saved, index, count)) => { *fallback_session = saved; Some((index, count)) }
        Err(error) => {
            app.state::<AppState>().recording.save_failed(app, PendingSave::Capture {
                step, data_url: data_url.to_string(), width: out_w, height: out_h,
            }, error);
            None
        }
    }
}

fn persist_double_click_merge(
    app: &AppHandle, session_id: &str, fallback_session: &mut Value, step_index: usize,
) -> Option<(usize, String)> {
    let result = (|| -> Result<(Value, usize, String), String> {
        let state = app.state::<AppState>();
        let ws = state.workspace.lock().map_err(|e| e.to_string())?;
        let mut latest = ws.get_session(session_id)?.ok_or("Recording project is missing")?;
        let steps = latest.get_mut("steps").and_then(Value::as_array_mut).ok_or("Recording is missing steps")?;
        let prev = steps.get_mut(step_index).ok_or("Previous click is missing")?;
        let app_name = prev.pointer("/desktop/appName").and_then(Value::as_str).unwrap_or("");
        let control = prev.pointer("/desktop/controlName").and_then(Value::as_str);
        let label = build_step_label("double-click", app_name, control, None);
        prev["kind"] = json!("double-click");
        prev["label"] = json!(label);
        let count = steps.len();
        latest["updatedAt"] = json!(now_millis());
        let saved = ws.save_session(latest)?;
        Ok((saved, count, label))
    })();
    match result {
        Ok((saved, count, label)) => { *fallback_session = saved; Some((count, label)) }
        Err(error) => {
            app.state::<AppState>().recording.save_failed(app, PendingSave::DoubleClick(step_index), error);
            None
        }
    }
}

fn persist_undo_last_step(app: &AppHandle, session_id: &str, fallback_session: &mut Value, initial_step_count: usize) -> Option<usize> {
    let result = (|| -> Result<Option<(Value, usize)>, String> {
        let state = app.state::<AppState>();
        let ws = state.workspace.lock().map_err(|e| e.to_string())?;
        let mut latest = ws.get_session(session_id)?.ok_or("Recording project is missing")?;
        let steps = latest.get_mut("steps").and_then(Value::as_array_mut).ok_or("Recording is missing steps")?;
        if steps.len() <= initial_step_count { return Ok(None); }
        let Some(removed) = steps.pop() else { return Ok(None) };
        let count = steps.len();
        latest["updatedAt"] = json!(now_millis());
        // Commit metadata before deleting the now-unreferenced image.
        let saved = ws.save_session(latest)?;
        if let Some(step_id) = removed["id"].as_str() {
            if let Err(error) = ws.delete_frame(step_id, Some(session_id), Some(step_id)) {
                eprintln!("[storage] Deferred orphan cleanup: {error}");
            }
        }
        Ok(Some((saved, count)))
    })();
    match result {
        Ok(Some((saved, count))) => { *fallback_session = saved; Some(count) }
        Ok(None) => None,
        Err(error) => {
            app.state::<AppState>().recording.save_failed(app, PendingSave::Undo, error);
            None
        }
    }
}

fn is_double_click(prev: &LastClick, x: i32, y: i32, ts: u64) -> bool {
    ts.saturating_sub(prev.timestamp_ms) <= DOUBLE_CLICK_MS
        && (x - prev.x).abs() <= DOUBLE_CLICK_RADIUS_PX
        && (y - prev.y).abs() <= DOUBLE_CLICK_RADIUS_PX
}

fn finalize_active_input(
    app: &AppHandle,
    target: &CaptureTarget,
    session_id: &str,
    fallback_session: &mut Value,
    active: ActiveInputSession,
    now_ms: u64,
    enter_key: bool,
) {
    if active.key_count == 0 {
        return;
    }
    let capture_rect = target.live_rect();
    if !capture_rect.is_valid() {
        return;
    }
    let locked_hwnd = match target {
        CaptureTarget::Window { hwnd, .. } => Some(*hwnd),
        _ => None,
    };
    let Ok((mut after_rgba, out_w, out_h)) = capture_window_or_rect_rgba_scaled(
        locked_hwnd,
        capture_rect,
        DEFAULT_MAX_CAPTURE_WIDTH,
        locked_hwnd.is_some(),
    ) else {
        return;
    };

    // Query focused UIA element for post-typing ValuePattern (NEVER read plaintext on password fields).
    let focused = if active.is_password {
        None
    } else {
        query_focused_element()
    };
    let focused_is_password = active.is_password
        || focused.as_ref().is_some_and(|u| u.is_password);
    let final_value = if focused_is_password {
        None
    } else {
        focused.as_ref().and_then(|u| u.value.as_deref())
    };
    let duration_ms = now_ms.saturating_sub(active.started_ms).max(180);

    // Pre-build micro frame descriptors (saved only if non-sensitive & micro-clip mode is chosen).
    let candidate_micro_meta: Vec<Value> = active
        .micro_frames
        .iter()
        .enumerate()
        .map(|(i, mf)| {
            let fid = format!("{}_m{i}", active.step_id);
            json!({
                "timeMs": mf.time_ms,
                "frameId": fid,
                "src": format!("frames/{fid}.jpg"),
            })
        })
        .collect();

    let (input_payload, sensitive) = build_desktop_input_payload(
        active.initial_value.as_deref(),
        final_value,
        focused_is_password,
        active.key_count,
        duration_ms,
        active.computed_style.clone(),
        candidate_micro_meta,
        active.nrect,
    );

    let auto_redact = read_auto_redact_enabled(app);
    if sensitive && auto_redact {
        if let Some(nr) = active.nrect {
            let mask_box = RedactionBox {
                x: nr.x,
                y: nr.y,
                w: nr.w,
                h: nr.h,
                mode: "blur".to_string(),
                source: "auto".to_string(),
                baked: true,
                pii_types: vec!["sensitive_input".to_string()],
            };
            blur_rgba_regions_in_place(&mut after_rgba, out_w, out_h, &[mask_box]);
        }
    }

    let Ok(after_data_url) = encode_rgba_for_storage(&after_rgba, out_w, out_h) else {
        return;
    };
    let after_frame_id = format!("{}_after", active.step_id);

    let is_micro_clip =
        input_payload.get("renderMode").and_then(Value::as_str) == Some("micro-clip");
    let state = app.state::<AppState>();
    let Ok(ws) = state.workspace.lock() else {
        return;
    };
    if ws
        .save_frame(session_id, &after_frame_id, &after_data_url, None)
        .is_err()
    {
        return;
    }
    if is_micro_clip && !sensitive {
        for (i, mf) in active.micro_frames.iter().enumerate() {
            let fid = format!("{}_m{i}", active.step_id);
            let _ = ws.save_frame(session_id, &fid, &mf.data_url, None);
        }
    }
    let Ok(Some(mut latest)) = ws.get_session(session_id) else {
        return;
    };
    let Some(steps) = latest.get_mut("steps").and_then(Value::as_array_mut) else {
        return;
    };
    let Some(step) = steps
        .iter_mut()
        .find(|row| row["id"].as_str() == Some(active.step_id.as_str()))
    else {
        return;
    };

    let typed_preview = input_payload
        .get("typedText")
        .and_then(Value::as_str)
        .unwrap_or("");
    let label = if !active.control_name.is_empty() {
        format!("Type in \"{}\"", active.control_name)
    } else if !sensitive && !typed_preview.is_empty() {
        let short: String = typed_preview.chars().take(28).collect();
        format!("Type \"{short}\"")
    } else {
        build_step_label("input", &active.app_name, None, None)
    };

    let before_fid = step["frameId"]
        .as_str()
        .unwrap_or(&active.step_id)
        .to_string();
    step["kind"] = json!("input");
    step["label"] = json!(label);
    step["afterFrameId"] = json!(after_frame_id);
    step["frame"] = json!({
        "before": format!("frames/{before_fid}.jpg"),
        "after": format!("frames/{after_frame_id}.jpg"),
    });
    step["input"] = input_payload;
    if enter_key {
        step["keystroke"] = json!({
            "keys": ["Enter"],
            "display": "Enter",
        });
    }
    if sensitive {
        if let Some(types) = step.get_mut("piiTypes").and_then(Value::as_array_mut) {
            if !types.iter().any(|v| v.as_str() == Some("sensitive_input")) {
                types.push(json!("sensitive_input"));
            }
        }
    }
    if auto_redact {
        step["ocrStatus"] = json!("pending");
    }
    latest["updatedAt"] = json!(now_millis());
    if let Ok(saved) = ws.save_session(latest) {
        *fallback_session = saved;
        drop(ws);
        if auto_redact {
            enqueue_step_ocr(app.clone(), session_id.to_string(), active.step_id);
        }
    }
}

fn run_capture_worker(
    app: AppHandle,
    target: CaptureTarget,
    mut session: Value,
    paused: Arc<AtomicBool>,
    step_count_atomic: Arc<AtomicUsize>,
    rx: Receiver<WorkerMsg>,
) -> usize {
    let self_pid = std::process::id();
    let session_id = session["id"].as_str().unwrap_or("").to_string();
    let initial_step_count = session["steps"].as_array().map_or(0, Vec::len);
    let mut last_click: Option<LastClick> = None;
    let mut active_input: Option<ActiveInputSession> = None;

    while let Ok(msg) = rx.recv() {
        if !matches!(&msg, WorkerMsg::Stop | WorkerMsg::RetrySave)
            && app.state::<AppState>().recording.has_pending_save() { continue; }
        match msg {
            WorkerMsg::Stop => {
                if let Some(inp) = active_input.take() {
                    finalize_active_input(
                        &app,
                        &target,
                        &session_id,
                        &mut session,
                        inp,
                        now_millis(),
                        false,
                    );
                }
                break;
            }
            WorkerMsg::RetrySave => {
                let pending = app.state::<AppState>().recording.pending_save.lock().ok().and_then(|mut p| p.take());
                let count = match pending {
                    Some(PendingSave::Capture { step, data_url, width, height }) => {
                        let step_id = step["id"].as_str().unwrap_or("").to_string();
                        let needs_ocr = step["ocrStatus"].as_str() == Some("pending");
                        let saved = persist_appended_step(&app, &session_id, &mut session, step, width, height, &data_url);
                        if saved.is_some() && needs_ocr { enqueue_step_ocr(app.clone(), session_id.clone(), step_id); }
                        saved.map(|(_, count)| count)
                    }
                    Some(PendingSave::DoubleClick(index)) => persist_double_click_merge(&app, &session_id, &mut session, index).map(|(count, _)| count),
                    Some(PendingSave::Undo) => persist_undo_last_step(&app, &session_id, &mut session, initial_step_count),
                    None => None,
                };
                if let Some(count) = count {
                    step_count_atomic.store(count, Ordering::SeqCst);
                    last_click = None;
                    let controller = &app.state::<AppState>().recording;
                    if let Ok(mut error) = controller.storage_error.lock() { error.clear(); }
                    paused.store(false, Ordering::SeqCst);
                    let _ = app.emit("clickdemo://step-captured", json!({ "sessionId": session_id, "stepCount": count, "retried": true }));
                    let _ = app.emit("clickdemo://recording-status", controller.snapshot());
                }
            },
            WorkerMsg::UndoLast => {
                active_input = None;
                if let Some(new_count) = persist_undo_last_step(&app, &session_id, &mut session, initial_step_count) {
                    step_count_atomic.store(new_count, Ordering::SeqCst);
                    last_click = None;
                    let _ = app.emit(
                        "clickdemo://step-captured",
                        json!({
                            "sessionId": session_id,
                            "stepCount": new_count,
                            "maxSteps": MAX_STEPS,
                            "undone": true,
                        }),
                    );
                }
            }
            WorkerMsg::CaptureResult => {
                if let Some(inp) = active_input.take() {
                    finalize_active_input(
                        &app,
                        &target,
                        &session_id,
                        &mut session,
                        inp,
                        now_millis(),
                        false,
                    );
                }
                if step_count_atomic.load(Ordering::SeqCst) >= MAX_STEPS {
                    continue;
                }
                let rect = target.live_rect();
                if !rect.is_valid() {
                    continue;
                }
                let hwnd = match &target {
                    CaptureTarget::Window { hwnd, .. } => Some(*hwnd),
                    _ => None,
                };
                let Ok((rgba, out_w, out_h)) =
                    capture_window_or_rect_rgba_scaled(hwnd, rect, DEFAULT_MAX_CAPTURE_WIDTH, true)
                else {
                    continue;
                };
                let Ok(data_url) = encode_rgba_for_storage(&rgba, out_w, out_h) else {
                    continue;
                };
                let idx = step_count_atomic.load(Ordering::SeqCst);
                let step_id = make_id("step", idx + 1);
                let auto_redact = read_auto_redact_enabled(&app);
                let frame_id = step_id.clone();

                let (app_name, window_title) = match &target {
                    CaptureTarget::Window {
                        app_name, title, ..
                    } => (app_name.clone(), title.clone()),
                    _ => (String::new(), String::new()),
                };
                let label = build_step_label("result", &app_name, None, None);
                let step = json!({
                    "id": step_id,
                    "kind": "result",
                    "label": label,
                    "note": "",
                    "calloutTitle": "",
                    "calloutBody": "",
                    "spotlight": false,
                    "selector": "",
                    "pageUrl": "",
                    "nx": 0.5,
                    "ny": 0.5,
                    "x": (out_w as f64) * 0.5,
                    "y": (out_h as f64) * 0.5,
                    "viewport": { "width": out_w, "height": out_h },
                    "devicePixelRatio": 1,
                    "rect": Value::Null,
                    "nRect": Value::Null,
                    "scroll": { "x": 0, "y": 0 },
                    "zoomEnabled": false,
                    "scale": 1.0,
                    "timestamp": now_millis(),
                    "durationMs": 900,
                    "holdMs": 1800,
                    "frameId": frame_id,
                    "piiTypes": [],
                    "regions": [],
                    "desktop": {
                        "appName": app_name,
                        "windowTitle": window_title,
                        "controlName": "",
                        "controlType": "",
                        "captureMode": target.mode_str(),
                    },
                    "keystroke": Value::Null,
                    "annotations": [],
                    "ocrStatus": if auto_redact { "pending" } else { "skipped" },
                });

                if let Some((_, new_count)) = persist_appended_step(
                    &app,
                    &session_id,
                    &mut session,
                    step,
                    out_w,
                    out_h,
                            &data_url,
                ) {
                    step_count_atomic.store(new_count, Ordering::SeqCst);
                    last_click = None;
                    if auto_redact {
                        enqueue_step_ocr(app.clone(), session_id.clone(), step_id);
                    }
                    let _ = app.emit(
                        "clickdemo://step-captured",
                        json!({
                            "sessionId": session_id,
                            "stepCount": new_count,
                            "maxSteps": MAX_STEPS,
                            "kind": "result",
                            "label": label,
                        }),
                    );
                }
            }
            WorkerMsg::Input(event) => {
                if paused.load(Ordering::Relaxed) {
                    continue;
                }

                match event {
                    RawInputEvent::MouseClick {
                        x,
                        y,
                        button,
                        timestamp_ms,
                    } => {
                        let pt_info = window_info_at_point(x, y);
                        // Ignore any clicks on ClickVideo's own floating HUD or main window.
                        if let Some(ref info) = pt_info {
                            if info.pid == self_pid {
                                continue;
                            }
                        }

                        let capture_rect = target.live_rect();
                        if !capture_rect.is_valid() {
                            continue;
                        }

                        // Filter points outside target region/display/window.
                        let in_target = match &target {
                            CaptureTarget::Window { pid, .. } => {
                                capture_rect.contains_point(x, y)
                                    || pt_info
                                        .as_ref()
                                        .map(|i| i.pid == *pid)
                                        .unwrap_or(false)
                            }
                            CaptureTarget::Region { .. } | CaptureTarget::Display { .. } => {
                                capture_rect.contains_point(x, y)
                            }
                        };
                        if !in_target {
                            continue;
                        }

                        if let Some(inp) = active_input.take() {
                            finalize_active_input(
                                &app,
                                &target,
                                &session_id,
                                &mut session,
                                inp,
                                timestamp_ms,
                                false,
                            );
                        }

                        // Merge rapid double-click on same position into previous step.
                        if button == MouseButtonKind::Left {
                            if let Some(ref prev) = last_click {
                                if is_double_click(prev, x, y, timestamp_ms) {
                                    if let Some((total_steps, new_label)) =
                                        persist_double_click_merge(
                                            &app,
                                            &session_id,
                                            &mut session,
                                            prev.step_index,
                                        )
                                    {
                                        let _ = app.emit(
                                            "clickdemo://step-captured",
                                            json!({
                                                "sessionId": session_id,
                                                "stepCount": total_steps,
                                                "maxSteps": MAX_STEPS,
                                                "kind": "double-click",
                                                "label": new_label,
                                                "merged": true,
                                            }),
                                        );
                                        last_click = None;
                                        continue;
                                    }
                                }
                            }
                        }

                        if step_count_atomic.load(Ordering::SeqCst) >= MAX_STEPS {
                            continue;
                        }

                        // Capture frame FIRST so dropdowns/context menus are frozen before they dismiss.
                        // When clicking directly on a locked window (not an external popup menu), prefer
                        // DWM PrintWindow so partially occluded / hardware-accelerated windows capture cleanly.
                        let (locked_hwnd, prefer_dwm) = match &target {
                            CaptureTarget::Window { hwnd, .. } => {
                                let same_hwnd = pt_info
                                    .as_ref()
                                    .map(|i| i.hwnd == *hwnd)
                                    .unwrap_or(false);
                                (Some(*hwnd), same_hwnd)
                            }
                            _ => (None, false),
                        };
                        let Ok((mut rgba, out_w, out_h)) = capture_window_or_rect_rgba_scaled(
                            locked_hwnd,
                            capture_rect,
                            DEFAULT_MAX_CAPTURE_WIDTH,
                            prefer_dwm,
                        ) else {
                            continue;
                        };
                        let fp = frame_fingerprint(&rgba, out_w, out_h);

                        // Skip near-identical accidental rapid clicks on an unchanged screen.
                        if let Some(ref prev) = last_click {
                            if timestamp_ms.saturating_sub(prev.timestamp_ms) <= 450
                                && (x - prev.x).abs() <= 14
                                && (y - prev.y).abs() <= 14
                                && prev.fingerprint == fp
                            {
                                continue;
                            }
                        }

                        // Query Windows UI Automation on dedicated STA thread (80ms timeout fallback).
                        let (nx, ny) = capture_rect.normalize_point(x, y);
                        let uia_info = query_element_at_point(x, y);
                        let control_name = uia_info
                            .as_ref()
                            .map(|u| u.control_name.clone())
                            .unwrap_or_default();
                        let control_type = uia_info
                            .as_ref()
                            .map(|u| u.control_type.clone())
                            .unwrap_or_default();
                        let (nrect, target_source) = match uia_info
                            .as_ref()
                            .and_then(|u| u.bounding_rect)
                            .and_then(|r| normalize_uia_control_rect(r, capture_rect, &control_type))
                        {
                            Some(nr) => (Some(nr), TargetRectSource::Uia.as_str()),
                            None => match detect_local_contour_rect(&rgba, out_w, out_h, nx, ny) {
                                Some(nr) => (Some(nr), TargetRectSource::Contour.as_str()),
                                None => (None, "none"),
                            },
                        };
                        let (zoom_enabled, scale) = suggest_scale_for_nrect(nrect);

                        let auto_redact = read_auto_redact_enabled(&app);
                        let mut initial_regions: Vec<Value> = Vec::new();
                        let mut initial_pii_types: Vec<String> = Vec::new();
                        if auto_redact {
                            if let (Some(u), Some(nr)) = (uia_info.as_ref(), nrect) {
                                if u.is_password {
                                    let pw_box = RedactionBox {
                                        x: nr.x,
                                        y: nr.y,
                                        w: nr.w,
                                        h: nr.h,
                                        mode: "blur".to_string(),
                                        source: "auto".to_string(),
                                        baked: true,
                                        pii_types: vec!["password".to_string()],
                                    };
                                    blur_rgba_regions_in_place(&mut rgba, out_w, out_h, &[pw_box.clone()]);
                                    if let Ok(v) = serde_json::to_value(&pw_box) {
                                        initial_regions.push(v);
                                    }
                                    initial_pii_types.push("password".to_string());
                                }
                            }
                        }

                        let Ok(data_url) = encode_rgba_for_storage(&rgba, out_w, out_h)
                        else {
                            continue;
                        };

                        let kind = match button {
                            MouseButtonKind::Left => "click",
                            MouseButtonKind::Right => "right-click",
                        };
                        let (app_name, window_title) = match (&target, pt_info) {
                            (_, Some(info)) => (info.app_name, info.window_title),
                            (
                                CaptureTarget::Window {
                                    app_name, title, ..
                                },
                                None,
                            ) => (app_name.clone(), title.clone()),
                            _ => (String::new(), String::new()),
                        };
                        let label = build_step_label(
                            kind,
                            &app_name,
                            if control_name.is_empty() {
                                None
                            } else {
                                Some(control_name.as_str())
                            },
                            None,
                        );
                        let idx = step_count_atomic.load(Ordering::SeqCst);
                        let step_id = make_id("step", idx + 1);

                        let frame_id = step_id.clone();

                        let nrect_json = nrect.map(|r| {
                            json!({
                                "x": r.x,
                                "y": r.y,
                                "w": r.w,
                                "h": r.h,
                            })
                        });
                        let rect_json = nrect.map(|r| {
                            json!({
                                "x": ((r.x * out_w as f64) * 100.0).round() / 100.0,
                                "y": ((r.y * out_h as f64) * 100.0).round() / 100.0,
                                "w": ((r.w * out_w as f64) * 100.0).round() / 100.0,
                                "h": ((r.h * out_h as f64) * 100.0).round() / 100.0,
                            })
                        });

                        let step = json!({
                            "id": step_id,
                            "kind": kind,
                            "label": label,
                            "note": "",
                            "calloutTitle": "",
                            "calloutBody": "",
                            "spotlight": true,
                            "selector": "",
                            "pageUrl": "",
                            "nx": nx,
                            "ny": ny,
                            "x": ((nx * (out_w as f64)) * 100.0).round() / 100.0,
                            "y": ((ny * (out_h as f64)) * 100.0).round() / 100.0,
                            "viewport": { "width": out_w, "height": out_h },
                            "devicePixelRatio": 1,
                            "rect": rect_json.unwrap_or(Value::Null),
                            "nRect": nrect_json.unwrap_or(Value::Null),
                            "scroll": { "x": 0, "y": 0 },
                            "zoomEnabled": zoom_enabled,
                            "scale": scale,
                            "timestamp": timestamp_ms,
                            "durationMs": 900,
                            "holdMs": 1400,
                            "frameId": frame_id,
                            "piiTypes": initial_pii_types,
                            "regions": initial_regions,
                            "desktop": {
                                "appName": app_name,
                                "windowTitle": window_title,
                                "controlName": control_name,
                                "controlType": control_type,
                                "captureMode": target.mode_str(),
                                "targetSource": target_source,
                            },
                            "keystroke": Value::Null,
                            "annotations": [],
                            "ocrStatus": if auto_redact { "pending" } else { "skipped" },
                        });

                        let is_editable_click = button == MouseButtonKind::Left
                            && uia_info
                                .as_ref()
                                .is_some_and(|u| u.is_editable || is_editable_control_type(&u.control_type));
                        let click_is_password = uia_info.as_ref().is_some_and(|u| u.is_password);
                        let click_initial_value = if click_is_password {
                            None
                        } else {
                            uia_info.as_ref().and_then(|u| u.value.clone())
                        };
                        let click_computed_style = if is_editable_click {
                            estimate_input_computed_style(&rgba, out_w, out_h, nrect)
                        } else {
                            Value::Null
                        };

                        if let Some((step_index, new_count)) = persist_appended_step(
                            &app,
                            &session_id,
                            &mut session,
                            step,
                            out_w,
                            out_h,
                            &data_url,
                        ) {
                            step_count_atomic.store(new_count, Ordering::SeqCst);
                            if button == MouseButtonKind::Left {
                                last_click = Some(LastClick {
                                    x,
                                    y,
                                    timestamp_ms,
                                    step_index,
                                    fingerprint: fp,
                                });
                            } else {
                                last_click = None;
                            }
                            if is_editable_click {
                                active_input = Some(ActiveInputSession {
                                    step_id: step_id.clone(),
                                    app_name: app_name.clone(),
                                    control_name: control_name.clone(),
                                    nrect,
                                    is_password: click_is_password,
                                    initial_value: click_initial_value,
                                    started_ms: timestamp_ms,
                                    last_micro_ms: timestamp_ms,
                                    last_micro_fp: fp,
                                    key_count: 0,
                                    computed_style: click_computed_style,
                                    micro_frames: Vec::new(),
                                });
                            }
                            if auto_redact {
                                enqueue_step_ocr(app.clone(), session_id.clone(), step_id);
                            }
                            let _ = app.emit(
                                "clickdemo://step-captured",
                                json!({
                                    "sessionId": session_id,
                                    "stepCount": new_count,
                                    "maxSteps": MAX_STEPS,
                                    "kind": kind,
                                    "label": label,
                                }),
                            );
                        }
                    }
                    RawInputEvent::KeyCombo {
                        keys,
                        display,
                        cursor_x,
                        cursor_y,
                        timestamp_ms,
                    } => {
                        if let Some(inp) = active_input.take() {
                            finalize_active_input(
                                &app,
                                &target,
                                &session_id,
                                &mut session,
                                inp,
                                timestamp_ms,
                                false,
                            );
                        }
                        if step_count_atomic.load(Ordering::SeqCst) >= MAX_STEPS {
                            continue;
                        }
                        let capture_rect = target.live_rect();
                        if !capture_rect.is_valid() {
                            continue;
                        }
                        let Ok((rgba, out_w, out_h)) =
                            capture_rect_rgba_scaled(capture_rect, DEFAULT_MAX_CAPTURE_WIDTH)
                        else {
                            continue;
                        };
                        let Ok(data_url) = encode_rgba_for_storage(&rgba, out_w, out_h)
                        else {
                            continue;
                        };
                        let (cx, cy) = get_cursor_position().unwrap_or((cursor_x, cursor_y));
                        let inside = capture_rect.contains_point(cx, cy);
                        let (nx, ny) = if inside {
                            capture_rect.normalize_point(cx, cy)
                        } else {
                            (0.5, 0.5)
                        };
                        let pt_info = window_info_at_point(cx, cy);
                        let (app_name, window_title) = match (&target, pt_info) {
                            (
                                CaptureTarget::Window {
                                    app_name, title, ..
                                },
                                _,
                            ) => (app_name.clone(), title.clone()),
                            (_, Some(info)) if info.pid != self_pid => {
                                (info.app_name, info.window_title)
                            }
                            _ => (String::new(), String::new()),
                        };
                        let label = build_step_label("shortcut", &app_name, None, Some(&display));
                        let idx = step_count_atomic.load(Ordering::SeqCst);
                        let step_id = make_id("step", idx + 1);
                        let auto_redact = read_auto_redact_enabled(&app);
                        let frame_id = step_id.clone();

                        let step = json!({
                            "id": step_id,
                            "kind": "shortcut",
                            "label": label,
                            "note": "",
                            "calloutTitle": display,
                            "calloutBody": "",
                            "spotlight": false,
                            "selector": "",
                            "pageUrl": "",
                            "nx": nx,
                            "ny": ny,
                            "x": ((nx * (out_w as f64)) * 100.0).round() / 100.0,
                            "y": ((ny * (out_h as f64)) * 100.0).round() / 100.0,
                            "viewport": { "width": out_w, "height": out_h },
                            "devicePixelRatio": 1,
                            "rect": Value::Null,
                            "nRect": Value::Null,
                            "scroll": { "x": 0, "y": 0 },
                            "zoomEnabled": false,
                            "scale": 1.0,
                            "timestamp": timestamp_ms,
                            "durationMs": 900,
                            "holdMs": 1600,
                            "frameId": frame_id,
                            "piiTypes": [],
                            "regions": [],
                            "desktop": {
                                "appName": app_name,
                                "windowTitle": window_title,
                                "controlName": "",
                                "controlType": "",
                                "captureMode": target.mode_str(),
                            },
                            "keystroke": {
                                "keys": keys,
                                "display": display,
                            },
                            "annotations": [],
                            "ocrStatus": if auto_redact { "pending" } else { "skipped" },
                        });

                        if let Some((_, new_count)) = persist_appended_step(
                            &app,
                            &session_id,
                            &mut session,
                            step,
                            out_w,
                            out_h,
                            &data_url,
                        ) {
                            step_count_atomic.store(new_count, Ordering::SeqCst);
                            last_click = None;
                            if auto_redact {
                                enqueue_step_ocr(app.clone(), session_id.clone(), step_id);
                            }
                            let _ = app.emit(
                                "clickdemo://step-captured",
                                json!({
                                    "sessionId": session_id,
                                    "stepCount": new_count,
                                    "maxSteps": MAX_STEPS,
                                    "kind": "shortcut",
                                    "label": label,
                                }),
                            );
                        }
                    }
                    RawInputEvent::TypingActivity {
                        timestamp_ms,
                        key_count,
                        ..
                    } => {
                        if let Some(ref mut inp) = active_input {
                            inp.key_count = inp.key_count.max(key_count);
                            if !inp.is_password
                                && inp.micro_frames.len() < MAX_MICRO_FRAMES
                                && timestamp_ms.saturating_sub(inp.last_micro_ms)
                                    >= MICRO_FRAME_INTERVAL_MS
                            {
                                let capture_rect = target.live_rect();
                                if capture_rect.is_valid() {
                                    let locked_hwnd = match &target {
                                        CaptureTarget::Window { hwnd, .. } => Some(*hwnd),
                                        _ => None,
                                    };
                                    if let Ok((rgba, out_w, out_h)) =
                                        capture_window_or_rect_rgba_scaled(
                                            locked_hwnd,
                                            capture_rect,
                                            DEFAULT_MAX_CAPTURE_WIDTH,
                                            locked_hwnd.is_some(),
                                        )
                                    {
                                        let fp = frame_fingerprint(&rgba, out_w, out_h);
                                        if fp != inp.last_micro_fp {
                                            if let Ok(url) =
                                                encode_rgba_for_storage(&rgba, out_w, out_h)
                                            {
                                                inp.last_micro_fp = fp;
                                                inp.last_micro_ms = timestamp_ms;
                                                inp.micro_frames.push(PendingMicroFrame {
                                                    time_ms: timestamp_ms
                                                        .saturating_sub(inp.started_ms),
                                                    data_url: url,
                                                });
                                            }
                                        }
                                    }
                                }
                            }
                        } else if key_count <= 3
                            && step_count_atomic.load(Ordering::SeqCst) < MAX_STEPS
                        {
                            // User tabbed into an editable field without clicking: bootstrap an input session.
                            let capture_rect = target.live_rect();
                            if capture_rect.is_valid() {
                                if let Some(focused) = query_focused_element() {
                                    if focused.is_editable {
                                        let focused_nrect = focused
                                            .bounding_rect
                                            .and_then(|r| {
                                                normalize_uia_control_rect(
                                                    r,
                                                    capture_rect,
                                                    &focused.control_type,
                                                )
                                            });
                                        if let Some(nr) = focused_nrect {
                                            let locked_hwnd = match &target {
                                                CaptureTarget::Window { hwnd, .. } => Some(*hwnd),
                                                _ => None,
                                            };
                                            if let Ok((mut rgba, out_w, out_h)) =
                                                capture_window_or_rect_rgba_scaled(
                                                    locked_hwnd,
                                                    capture_rect,
                                                    DEFAULT_MAX_CAPTURE_WIDTH,
                                                    locked_hwnd.is_some(),
                                                )
                                            {
                                                let auto_redact = read_auto_redact_enabled(&app);
                                                let mut regions = Vec::new();
                                                let mut pii_types = Vec::new();
                                                if focused.is_password && auto_redact {
                                                    let pw = RedactionBox {
                                                        x: nr.x,
                                                        y: nr.y,
                                                        w: nr.w,
                                                        h: nr.h,
                                                        mode: "blur".to_string(),
                                                        source: "auto".to_string(),
                                                        baked: true,
                                                        pii_types: vec!["password".to_string()],
                                                    };
                                                    blur_rgba_regions_in_place(
                                                        &mut rgba,
                                                        out_w,
                                                        out_h,
                                                        &[pw.clone()],
                                                    );
                                                    if let Ok(v) = serde_json::to_value(&pw) {
                                                        regions.push(v);
                                                    }
                                                    pii_types.push("password".to_string());
                                                }
                                                let style = estimate_input_computed_style(
                                                    &rgba,
                                                    out_w,
                                                    out_h,
                                                    Some(nr),
                                                );
                                                let fp = frame_fingerprint(&rgba, out_w, out_h);
                                                if let Ok(data_url) =
                                                    encode_rgba_for_storage(&rgba, out_w, out_h)
                                                {
                                                    let idx =
                                                        step_count_atomic.load(Ordering::SeqCst);
                                                    let step_id = make_id("step", idx + 1);
                                                    let (zoom_en, scale) =
                                                        suggest_scale_for_nrect(Some(nr));
                                                    let nx = (nr.x + nr.w * 0.5).clamp(0.0, 1.0);
                                                    let ny = (nr.y + nr.h * 0.5).clamp(0.0, 1.0);
                                                    let (app_name, window_title) = match &target {
                                                        CaptureTarget::Window {
                                                            app_name,
                                                            title,
                                                            ..
                                                        } => (app_name.clone(), title.clone()),
                                                        _ => (String::new(), String::new()),
                                                    };
                                                    let label = if !focused.control_name.is_empty()
                                                    {
                                                        format!("Type in \"{}\"", focused.control_name)
                                                    } else {
                                                        build_step_label(
                                                            "input",
                                                            &app_name,
                                                            None,
                                                            None,
                                                        )
                                                    };
                                                    let step = json!({
                                                        "id": step_id,
                                                        "kind": "input",
                                                        "label": label,
                                                        "note": "",
                                                        "calloutTitle": "",
                                                        "calloutBody": "",
                                                        "spotlight": true,
                                                        "selector": "",
                                                        "pageUrl": "",
                                                        "nx": nx,
                                                        "ny": ny,
                                                        "x": ((nx * out_w as f64) * 100.0).round() / 100.0,
                                                        "y": ((ny * out_h as f64) * 100.0).round() / 100.0,
                                                        "viewport": { "width": out_w, "height": out_h },
                                                        "devicePixelRatio": 1,
                                                        "rect": {
                                                            "x": ((nr.x * out_w as f64) * 100.0).round() / 100.0,
                                                            "y": ((nr.y * out_h as f64) * 100.0).round() / 100.0,
                                                            "w": ((nr.w * out_w as f64) * 100.0).round() / 100.0,
                                                            "h": ((nr.h * out_h as f64) * 100.0).round() / 100.0,
                                                        },
                                                        "nRect": { "x": nr.x, "y": nr.y, "w": nr.w, "h": nr.h },
                                                        "scroll": { "x": 0, "y": 0 },
                                                        "zoomEnabled": zoom_en,
                                                        "scale": scale,
                                                        "timestamp": timestamp_ms,
                                                        "durationMs": 900,
                                                        "holdMs": 1500,
                                                        "frameId": step_id,
                                                        "piiTypes": pii_types,
                                                        "regions": regions,
                                                        "desktop": {
                                                            "appName": app_name,
                                                            "windowTitle": window_title,
                                                            "controlName": focused.control_name,
                                                            "controlType": focused.control_type,
                                                            "captureMode": target.mode_str(),
                                                            "targetSource": TargetRectSource::Uia.as_str(),
                                                        },
                                                        "keystroke": Value::Null,
                                                        "annotations": [],
                                                        "ocrStatus": if auto_redact { "pending" } else { "skipped" },
                                                    });
                                                    if let Some((_, new_count)) =
                                                        persist_appended_step(
                                                            &app,
                                                            &session_id,
                                                            &mut session,
                                                            step,
                                                            out_w,
                                                            out_h,
                                                            &data_url,
                                                        )
                                                    {
                                                        step_count_atomic
                                                            .store(new_count, Ordering::SeqCst);
                                                        last_click = None;
                                                        active_input = Some(ActiveInputSession {
                                                            step_id: step_id.clone(),
                                                            app_name,
                                                            control_name: focused.control_name,
                                                            nrect: Some(nr),
                                                            is_password: focused.is_password,
                                                            initial_value: if focused.is_password {
                                                                None
                                                            } else {
                                                                focused.value
                                                            },
                                                            started_ms: timestamp_ms,
                                                            last_micro_ms: timestamp_ms,
                                                            last_micro_fp: fp,
                                                            key_count,
                                                            computed_style: style,
                                                            micro_frames: Vec::new(),
                                                        });
                                                        if auto_redact {
                                                            enqueue_step_ocr(
                                                                app.clone(),
                                                                session_id.clone(),
                                                                step_id,
                                                            );
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    RawInputEvent::TabAfterTyping {
                        timestamp_ms,
                        key_count,
                        ..
                    } => {
                        if let Some(mut inp) = active_input.take() {
                            inp.key_count = inp.key_count.max(key_count);
                            finalize_active_input(
                                &app,
                                &target,
                                &session_id,
                                &mut session,
                                inp,
                                timestamp_ms,
                                false,
                            );
                        }
                    }
                    RawInputEvent::EnterAfterTyping {
                        cursor_x,
                        cursor_y,
                        timestamp_ms,
                        key_count,
                    } => {
                        if let Some(mut inp) = active_input.take() {
                            inp.key_count = inp.key_count.max(key_count);
                            finalize_active_input(
                                &app,
                                &target,
                                &session_id,
                                &mut session,
                                inp,
                                timestamp_ms,
                                true,
                            );
                            continue;
                        }
                        if step_count_atomic.load(Ordering::SeqCst) >= MAX_STEPS {
                            continue;
                        }
                        let capture_rect = target.live_rect();
                        if !capture_rect.is_valid() {
                            continue;
                        }
                        let Ok((rgba, out_w, out_h)) =
                            capture_rect_rgba_scaled(capture_rect, DEFAULT_MAX_CAPTURE_WIDTH)
                        else {
                            continue;
                        };
                        let Ok(data_url) = encode_rgba_for_storage(&rgba, out_w, out_h)
                        else {
                            continue;
                        };
                        let (cx, cy) = get_cursor_position().unwrap_or((cursor_x, cursor_y));
                        let inside = capture_rect.contains_point(cx, cy);
                        let (nx, ny) = if inside {
                            capture_rect.normalize_point(cx, cy)
                        } else {
                            (0.5, 0.5)
                        };
                        let pt_info = window_info_at_point(cx, cy);
                        let (app_name, window_title) = match (&target, pt_info) {
                            (
                                CaptureTarget::Window {
                                    app_name, title, ..
                                },
                                _,
                            ) => (app_name.clone(), title.clone()),
                            (_, Some(info)) if info.pid != self_pid => {
                                (info.app_name, info.window_title)
                            }
                            _ => (String::new(), String::new()),
                        };
                        let label = build_step_label("input", &app_name, None, None);
                        let idx = step_count_atomic.load(Ordering::SeqCst);
                        let step_id = make_id("step", idx + 1);
                        let auto_redact = read_auto_redact_enabled(&app);
                        let frame_id = step_id.clone();

                        let step = json!({
                            "id": step_id,
                            "kind": "input",
                            "label": label,
                            "note": "",
                            "calloutTitle": "",
                            "calloutBody": "",
                            "spotlight": true,
                            "selector": "",
                            "pageUrl": "",
                            "nx": nx,
                            "ny": ny,
                            "x": ((nx * (out_w as f64)) * 100.0).round() / 100.0,
                            "y": ((ny * (out_h as f64)) * 100.0).round() / 100.0,
                            "viewport": { "width": out_w, "height": out_h },
                            "devicePixelRatio": 1,
                            "rect": Value::Null,
                            "nRect": Value::Null,
                            "scroll": { "x": 0, "y": 0 },
                            "zoomEnabled": inside,
                            "scale": if inside { 1.45 } else { 1.0 },
                            "timestamp": timestamp_ms,
                            "durationMs": 900,
                            "holdMs": 1500,
                            "frameId": frame_id,
                            "piiTypes": [],
                            "regions": [],
                            "desktop": {
                                "appName": app_name,
                                "windowTitle": window_title,
                                "controlName": "",
                                "controlType": "",
                                "captureMode": target.mode_str(),
                            },
                            "keystroke": {
                                "keys": ["Enter"],
                                "display": "Enter",
                            },
                            "annotations": [],
                            "ocrStatus": if auto_redact { "pending" } else { "skipped" },
                        });

                        if let Some((_, new_count)) = persist_appended_step(
                            &app,
                            &session_id,
                            &mut session,
                            step,
                            out_w,
                            out_h,
                            &data_url,
                        ) {
                            step_count_atomic.store(new_count, Ordering::SeqCst);
                            last_click = None;
                            if auto_redact {
                                enqueue_step_ocr(app.clone(), session_id.clone(), step_id);
                            }
                            let _ = app.emit(
                                "clickdemo://step-captured",
                                json!({
                                    "sessionId": session_id,
                                    "stepCount": new_count,
                                    "maxSteps": MAX_STEPS,
                                    "kind": "input",
                                    "label": label,
                                }),
                            );
                        }
                    }
                }
            }
        }
    }

    step_count_atomic.load(Ordering::SeqCst)
}

impl RecordingController {
    pub fn clear_recording_intent(&self) {
        if let Ok(mut intent) = self.pending_intent.lock() { *intent = None; }
    }

    pub fn prepare_recording(&self, app: &AppHandle, options: Value) -> Result<(), String> {
        if self.is_recording() || self.has_pending_save() { return Err("Recording is already active or a save needs retry.".into()); }
        let resume = options.get("resumeProjectId").filter(|v| !v.is_null());
        let retake = options.get("retakeTarget").filter(|v| !v.is_null());
        if resume.is_some() && retake.is_some() { return Err("Choose a continuation or a retake.".into()); }
        if resume.is_some() || retake.is_some() {
            let id = resume.and_then(Value::as_str).or_else(|| retake.and_then(|v| v["sessionId"].as_str())).ok_or("Recording target is missing")?;
            let state = app.state::<AppState>();
            let ws = state.workspace.lock().map_err(|e| e.to_string())?;
            let session = ws.get_session(id)?.ok_or("Recording project is missing")?;
            validate_recording_target(&session, &options)?;
        }
        *self.pending_intent.lock().map_err(|e| e.to_string())? = Some(options);
        Ok(())
    }
    fn has_pending_save(&self) -> bool {
        self.pending_save.lock().map(|pending| pending.is_some()).unwrap_or(false)
    }

    fn save_failed(&self, app: &AppHandle, pending: PendingSave, error: String) {
        if let Ok(mut value) = self.pending_save.lock() { *value = Some(pending); }
        if let Ok(mut value) = self.storage_error.lock() { *value = format!("Save failed. Retry after freeing storage. {error}"); }
        if let Ok(active) = self.active.lock() {
            if let Some(active) = active.as_ref() { active.paused.store(true, Ordering::SeqCst); }
        }
        let snap = self.snapshot();
        let _ = app.emit("clickdemo://recording-error", json!({ "message": snap.message, "retryable": true, "sessionId": snap.session_id }));
        let _ = app.emit("clickdemo://recording-status", snap);
    }

    pub fn is_recording(&self) -> bool {
        self.active
            .lock()
            .map(|guard| guard.is_some())
            .unwrap_or(false)
    }

    pub fn snapshot(&self) -> RecordingSnapshot {
        let Ok(guard) = self.active.lock() else {
            return RecordingSnapshot::default();
        };
        match guard.as_ref() {
            Some(act) => {
                let paused = act.paused.load(Ordering::Relaxed);
                RecordingSnapshot {
                    status: if paused {
                        RecordingStatus::Paused
                    } else {
                        RecordingStatus::Recording
                    },
                    recording: true,
                    paused,
                    session_id: Some(act.session_id.clone()),
                    step_count: act.step_count.load(Ordering::SeqCst),
                    initial_step_count: act.initial_step_count,
                    max_steps: MAX_STEPS,
                    capture_mode: Some(act.capture_mode.clone()),
                    message: self.storage_error.lock().map(|error| error.clone()).unwrap_or_default(),
                    can_retry: self.has_pending_save(),
                }
            }
            None => RecordingSnapshot::default(),
        }
    }

    pub fn start_recording(
        &self,
        app: &AppHandle,
        target: CaptureTarget,
    ) -> Result<RecordingSnapshot, String> {
        {
            let guard = self.active.lock().map_err(|e| e.to_string())?;
            if guard.is_some() {
                return Err("Recording is already active".to_string());
            }
        }

        let initial_rect = target.initial_rect();
        if !initial_rect.is_valid() {
            return Err("Selected capture target has invalid dimensions".to_string());
        }

        let now = now_millis();
        if let Ok(mut pending) = self.pending_save.lock() { *pending = None; }
        if let Ok(mut error) = self.storage_error.lock() { error.clear(); }
        let mut session_id = make_id("session", 1);
        let options = self.pending_intent.lock().map_err(|e| e.to_string())?.take().unwrap_or(Value::Null);
        let mut initial_session = json!({
            "id": session_id,
            "schema": 3,
            "title": target.default_title(),
            "description": "",
            "siteUrl": "",
            "motion": "smooth",
            "stageStyle": "framed",
            "director": Value::Null,
            "createdAt": now,
            "updatedAt": now,
            "recordingState": "recording",
            "viewport": {
                "width": initial_rect.width.min(DEFAULT_MAX_CAPTURE_WIDTH as i32),
                "height": initial_rect.height,
            },
            "steps": [],
        });

        let (ignored_shortcuts, initial_step_count) = {
            let state = app.state::<AppState>();
            let ws = state.workspace.lock().map_err(|e| e.to_string())?;
            let settings = ws.get_settings()?;
            apply_recording_style(&mut initial_session, &settings);
            if let Some(id) = options["resumeProjectId"].as_str() {
                let original = ws.get_session(id)?.ok_or("Recording project is missing")?;
                validate_recording_target(&original, &options)?;
                initial_session = continued_project(original);
                session_id = id.to_string();
            } else if let Some(target) = options.get("retakeTarget").filter(|value| !value.is_null()) {
                let id = target["sessionId"].as_str().ok_or("Retake project is missing")?;
                let original = ws.get_session(id)?.ok_or("Retake project is missing")?;
                validate_recording_target(&original, &options)?;
                initial_session["retakeTarget"] = target.clone();
                initial_session["title"] = json!(options["title"].as_str().unwrap_or("Retake").chars().take(120).collect::<String>());
            }
            let count = initial_session["steps"].as_array().map_or(0, Vec::len);
            ws.save_session(initial_session.clone())?;
            let cfg = ws.config();
            (vec![cfg.record_shortcut, cfg.capture_result_shortcut], count)
        };

        let paused = Arc::new(AtomicBool::new(false));
        let step_count = Arc::new(AtomicUsize::new(initial_step_count));
        let (worker_tx, worker_rx) = bounded::<WorkerMsg>(64);

        // Forward non-blocking input hook events into WorkerMsg.
        let (hook_tx, hook_rx) = bounded::<RawInputEvent>(64);
        let forward_tx = worker_tx.clone();
        thread::Builder::new()
            .name("clickvideo-hook-bridge".to_string())
            .spawn(move || {
                while let Ok(ev) = hook_rx.recv() {
                    if forward_tx.try_send(WorkerMsg::Input(ev)).is_err() {
                        // Drop only if worker queue is saturated; never stall hook.
                    }
                }
            })
            .map_err(|e| format!("Failed to spawn hook bridge: {e}"))?;

        let hook = InputHookHandle::start(hook_tx, Arc::clone(&paused), ignored_shortcuts)?;

        let app_clone = app.clone();
        let target_clone = target.clone();
        let paused_clone = Arc::clone(&paused);
        let step_count_clone = Arc::clone(&step_count);
        let worker_join = thread::Builder::new()
            .name("clickvideo-capture-worker".to_string())
            .spawn(move || {
                run_capture_worker(
                    app_clone,
                    target_clone,
                    initial_session,
                    paused_clone,
                    step_count_clone,
                    worker_rx,
                )
            })
            .map_err(|e| format!("Failed to spawn capture worker: {e}"))?;

        let capture_mode = target.mode_str().to_string();
        {
            let mut guard = self.active.lock().map_err(|e| e.to_string())?;
            *guard = Some(ActiveRecording {
                session_id: session_id.clone(),
                capture_mode: capture_mode.clone(),
                paused,
                step_count,
                initial_step_count,
                continuing: options["resumeProjectId"].is_string(),
                hook: Some(hook),
                worker: ActiveWorkerKind::Steps {
                    worker_tx,
                    worker_join: Some(worker_join),
                },
            });
        }

        let _ = open_hud_window(app, initial_rect);
        let snap = self.snapshot();
        let _ = app.emit("clickdemo://recording-status", &snap);
        Ok(snap)
    }

    pub fn start_video_recording(
        &self,
        app: &AppHandle,
        target: CaptureTarget,
        capture_system_audio: bool,
    ) -> Result<RecordingSnapshot, String> {
        {
            let guard = self.active.lock().map_err(|e| e.to_string())?;
            if guard.is_some() {
                return Err("Recording is already active".to_string());
            }
        }

        let initial_rect = target.initial_rect();
        if !initial_rect.is_valid() {
            return Err("Selected capture target has invalid dimensions".to_string());
        }
        let resource_dir = app.path().resource_dir().ok();
        let ffmpeg_bin = crate::video_capture::resolve_ffmpeg_binary_with_resources(
            resource_dir.as_deref(),
        )
        .or_else(resolve_ffmpeg_binary)
        .ok_or_else(|| {
            "Local ffmpeg was not found on PATH (set CLICKVIDEO_FFMPEG_PATH or install ffmpeg) for continuous video capture.".to_string()
        })?;

        if let Ok(mut pending) = self.pending_save.lock() {
            *pending = None;
        }
        if let Ok(mut error) = self.storage_error.lock() {
            error.clear();
        }
        let _ = self.pending_intent.lock().ok().map(|mut p| p.take());

        let (workspace_dir, ignored_shortcuts) = {
            let state = app.state::<AppState>();
            let ws = state.workspace.lock().map_err(|e| e.to_string())?;
            let cfg = ws.config();
            (
                ws.workspace_path(),
                vec![cfg.record_shortcut, cfg.capture_result_shortcut],
            )
        };

        let project_id = make_id("proj", 1);
        let title = target.default_title();
        let paused = Arc::new(AtomicBool::new(false));
        let seconds_counter = Arc::new(AtomicUsize::new(0));
        let (worker_tx, worker_rx) = bounded::<VideoWorkerMsg>(64);

        let (hook_tx, hook_rx) = bounded::<RawInputEvent>(64);
        let forward_tx = worker_tx.clone();
        thread::Builder::new()
            .name("clickvideo-video-hook-bridge".to_string())
            .spawn(move || {
                while let Ok(ev) = hook_rx.recv() {
                    let _ = forward_tx.try_send(VideoWorkerMsg::Input(ev));
                }
            })
            .map_err(|e| format!("Failed to spawn video hook bridge: {e}"))?;

        let hook = InputHookHandle::start(hook_tx, Arc::clone(&paused), ignored_shortcuts)?;

        let app_clone = app.clone();
        let target_clone = target.clone();
        let paused_clone = Arc::clone(&paused);
        let seconds_clone = Arc::clone(&seconds_counter);
        let project_id_clone = project_id.clone();
        let worker_join = thread::Builder::new()
            .name("clickvideo-video-worker".to_string())
            .spawn(move || {
                run_continuous_video_worker(
                    ffmpeg_bin,
                    workspace_dir,
                    project_id_clone.clone(),
                    title,
                    target_clone,
                    capture_system_audio,
                    paused_clone,
                    seconds_clone,
                    worker_rx,
                    move |secs| {
                        let _ = app_clone.emit(
                            "clickdemo://step-captured",
                            json!({
                                "sessionId": project_id_clone,
                                "stepCount": secs,
                                "maxSteps": MAX_STEPS,
                                "kind": "video-clip",
                            }),
                        );
                    },
                )
            })
            .map_err(|e| format!("Failed to spawn video capture worker: {e}"))?;

        let capture_mode = format!("video:{}", target.mode_str());
        {
            let mut guard = self.active.lock().map_err(|e| e.to_string())?;
            *guard = Some(ActiveRecording {
                session_id: project_id.clone(),
                capture_mode,
                paused,
                step_count: seconds_counter,
                initial_step_count: 0,
                continuing: false,
                hook: Some(hook),
                worker: ActiveWorkerKind::Video {
                    worker_tx,
                    worker_join: Some(worker_join),
                },
            });
        }

        let _ = open_hud_window(app, initial_rect);
        let snap = self.snapshot();
        let _ = app.emit("clickdemo://recording-status", &snap);
        Ok(snap)
    }

    pub fn set_paused(&self, app: &AppHandle, next_paused: bool) -> RecordingSnapshot {
        self.pause_session(app, next_paused, None).unwrap_or_default()
    }

    pub fn pause_session(&self, app: &AppHandle, next_paused: bool, expected: Option<&str>) -> Result<RecordingSnapshot, String> {
        if let Ok(guard) = self.active.lock() {
            if expected.is_some() && guard.as_ref().map(|a| a.session_id.as_str()) != expected {
                return Err("Recording session changed".into());
            }
            if let Some(act) = guard.as_ref() {
                if !next_paused && self.has_pending_save() {
                    if let ActiveWorkerKind::Steps { worker_tx, .. } = &act.worker {
                        let _ = worker_tx.try_send(WorkerMsg::RetrySave);
                    }
                } else {
                    act.paused.store(next_paused, Ordering::SeqCst);
                }
            }
        }
        let snap = self.snapshot();
        let _ = app.emit("clickdemo://recording-status", &snap);
        Ok(snap)
    }

    pub fn capture_manual_result(&self) -> Result<(), String> {
        self.capture_session_result(None)
    }

    pub fn capture_session_result(&self, expected: Option<&str>) -> Result<(), String> {
        let guard = self.active.lock().map_err(|e| e.to_string())?;
        let Some(act) = guard.as_ref() else {
            return Err("No active recording".to_string());
        };
        if expected.is_some_and(|id| id != act.session_id || act.paused.load(Ordering::Relaxed)) {
            return Err("Recording session changed or paused".into());
        }
        match &act.worker {
            ActiveWorkerKind::Steps { worker_tx, .. } => worker_tx
                .try_send(WorkerMsg::CaptureResult)
                .map_err(|e| format!("Failed to queue manual capture: {e}")),
            ActiveWorkerKind::Video { .. } => {
                Err("Manual snapshot is only available in Smart Steps mode.".to_string())
            }
        }
    }

    pub fn undo_last_step(&self) -> Result<(), String> {
        let guard = self.active.lock().map_err(|e| e.to_string())?;
        let Some(act) = guard.as_ref() else {
            return Err("No active recording".to_string());
        };
        match &act.worker {
            ActiveWorkerKind::Steps { worker_tx, .. } => {
                if act.step_count.load(Ordering::SeqCst) <= act.initial_step_count {
                    return Err("No new steps to undo".into());
                }
                worker_tx
                    .try_send(WorkerMsg::UndoLast)
                    .map_err(|e| format!("Failed to queue undo: {e}"))
            }
            ActiveWorkerKind::Video { .. } => {
                Err("Undo step is only available in Smart Steps mode.".to_string())
            }
        }
    }

    pub fn stop_recording(&self, app: &AppHandle) -> RecordingSnapshot {
        self.stop_session(app, None).unwrap_or_default()
    }

    pub fn stop_session(&self, app: &AppHandle, expected: Option<&str>) -> Result<RecordingSnapshot, String> {
        let taken = {
            let mut guard = self.active.lock().map_err(|e| e.to_string())?;
            if expected.is_some() && guard.as_ref().map(|a| a.session_id.as_str()) != expected {
                return Err("Recording session changed".into());
            }
            guard.take()
        };
        Ok(self.finish_recording(app, taken))
    }

    fn finish_recording(&self, app: &AppHandle, taken: Option<ActiveRecording>) -> RecordingSnapshot {
        let Some(mut active) = taken else {
            close_hud_window(app);
            return RecordingSnapshot::default();
        };

        if let Some(hook) = active.hook.take() {
            hook.stop();
        }

        let session_id = active.session_id.clone();
        match active.worker {
            ActiveWorkerKind::Video {
                worker_tx,
                mut worker_join,
            } => {
                let _ = worker_tx.send(VideoWorkerMsg::Stop);
                let finished = worker_join
                    .take()
                    .and_then(|j| j.join().ok())
                    .unwrap_or(Ok(None));
                close_hud_window(app);
                show_main_window(app);

                let (discarded, duration_secs, msg) = match finished {
                    Ok(Some(info)) => {
                        crate::engine::emit_project_open(app, &info.project_id);
                        let secs = ((info.duration_ms + 500) / 1000).max(1) as usize;
                        (
                            false,
                            secs,
                            format!(
                                "Saved continuous video clip ({} frames, {:.1}s).",
                                info.frame_count,
                                info.duration_ms as f64 / 1000.0
                            ),
                        )
                    }
                    Ok(None) => (true, 0, "Empty video recording discarded.".to_string()),
                    Err(err) => (true, 0, err),
                };

                let snap = RecordingSnapshot {
                    status: RecordingStatus::Idle,
                    recording: false,
                    paused: false,
                    session_id: if discarded {
                        None
                    } else {
                        Some(session_id.clone())
                    },
                    step_count: duration_secs,
                    initial_step_count: 0,
                    max_steps: MAX_STEPS,
                    capture_mode: Some(active.capture_mode),
                    can_retry: false,
                    message: msg,
                };
                let _ = app.emit("clickdemo://recording-status", &snap);
                let _ = app.emit(
                    "clickdemo://recording-complete",
                    json!({
                        "sessionId": if discarded { Value::Null } else { json!(session_id) },
                        "stepCount": duration_secs,
                        "discarded": discarded,
                        "videoClip": !discarded,
                    }),
                );
                return snap;
            }
            ActiveWorkerKind::Steps {
                worker_tx,
                mut worker_join,
            } => {
                if self.has_pending_save() {
                    let _ = worker_tx.send(WorkerMsg::RetrySave);
                }
                let _ = worker_tx.send(WorkerMsg::Stop);
                let final_steps = worker_join
                    .take()
                    .and_then(|j| j.join().ok())
                    .unwrap_or_else(|| active.step_count.load(Ordering::SeqCst));

                let pending = self.has_pending_save();
                let discarded = final_steps == 0 && !pending && !active.continuing;
                if discarded {
                    if let Ok(ws) = app.state::<AppState>().workspace.lock() {
                        let _ = ws.delete_session(&session_id);
                    }
                } else if !pending {
                    if let Ok(ws) = app.state::<AppState>().workspace.lock() {
                        if let Ok(Some(mut session)) = ws.get_session(&session_id) {
                            session["recordingState"] = json!("complete");
                            if let Err(error) = ws.save_session(session) {
                                if let Ok(mut message) = self.storage_error.lock() {
                                    *message = error;
                                }
                            }
                        }
                    }
                }

                close_hud_window(app);
                show_main_window(app);
                if !discarded {
                    crate::engine::emit_project_open(app, &session_id);
                }

                let snap = RecordingSnapshot {
                    status: RecordingStatus::Idle,
                    recording: false,
                    paused: false,
                    session_id: if discarded {
                        None
                    } else {
                        Some(session_id.clone())
                    },
                    step_count: final_steps,
                    initial_step_count: active.initial_step_count,
                    max_steps: MAX_STEPS,
                    capture_mode: Some(active.capture_mode),
                    can_retry: false,
                    message: if pending {
                        format!("Saved {final_steps} step(s). One step could not be saved. Review this project before continuing.")
                    } else if discarded {
                        "No steps captured — empty recording discarded.".to_string()
                    } else {
                        format!("Saved {final_steps} step(s).")
                    },
                };
                let _ = app.emit("clickdemo://recording-status", &snap);
                let _ = app.emit(
                    "clickdemo://recording-complete",
                    json!({
                        "sessionId": if discarded { Value::Null } else { json!(session_id) },
                        "stepCount": final_steps,
                        "initialStepCount": active.initial_step_count,
                        "newStepCount": final_steps.saturating_sub(active.initial_step_count),
                        "discarded": discarded,
                        "pendingSave": pending,
                        "warning": if pending { self.storage_error.lock().map(|e| e.clone()).unwrap_or_default() } else { String::new() },
                    }),
                );
                snap
            }
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn continuation_and_retakes_validate_exact_targets_and_preserve_steps() {
        let session = serde_json::json!({ "id": "project", "revisionId": "revision", "updatedAt": 42,
            "historyOf": null, "projectId": "lineage", "steps": [{ "id": "step", "label": "Keep", "ocrStatus": "done" }] });
        let options = serde_json::json!({ "resumeProjectId": "project", "resumeBase": { "revisionId": "revision", "updatedAt": 42 } });
        assert!(super::validate_recording_target(&session, &options).is_ok());
        let continued = super::continued_project(session.clone());
        assert_eq!(continued["id"], session["id"]);
        assert_eq!(continued["projectId"], session["projectId"]);
        assert_eq!(continued["steps"], session["steps"]);
        assert_ne!(continued["revisionId"], session["revisionId"]);
        assert!(super::validate_recording_target(&continued, &options).is_err());
        let mut changed = session.clone();
        changed["updatedAt"] = serde_json::json!(43);
        assert!(super::validate_recording_target(&changed, &options).is_err());
        changed = session.clone();
        changed["steps"][0]["ocrStatus"] = serde_json::json!("pending");
        assert!(super::validate_recording_target(&changed, &options).is_err());
        changed = session.clone();
        changed["steps"] = serde_json::json!(vec![session["steps"][0].clone(); super::MAX_STEPS]);
        assert!(super::validate_recording_target(&changed, &options).is_err());
        let mut retake = serde_json::json!({ "retakeTarget": { "sessionId": "project", "stepId": "step", "base": options["resumeBase"] } });
        assert!(super::validate_recording_target(&session, &retake).is_ok());
        retake["retakeTarget"]["stepId"] = serde_json::json!("missing");
        assert!(super::validate_recording_target(&session, &retake).is_err());
    }

    #[test]
    fn recording_preferences_apply_only_supported_styles() {
        let mut session = serde_json::json!({ "motion": "smooth", "stageStyle": "framed", "steps": [] });
        super::apply_recording_style(&mut session, &serde_json::json!({
            "workflowPreset": "article", "workflowStyle": { "motion": "invalid", "stageStyle": "bleed", "director": { "aspectRatio": "auto" } }
        }));
        assert_eq!(session["workflowPreset"], "article");
        assert_eq!(session["motion"], "smooth");
        assert_eq!(session["stageStyle"], "bleed");
        assert!(session["director"].is_object());
        assert_eq!(session["steps"], serde_json::json!([]));
    }

    use super::*;

    #[test]
    fn frame_fingerprint_matches_identical_frames_and_differs_on_ui_change() {
        let mut a = vec![24u8; 64 * 64 * 4];
        let b = a.clone();
        assert_eq!(frame_fingerprint(&a, 64, 64), frame_fingerprint(&b, 64, 64));
        // Simulate a popup/button change across a visible block.
        for i in (0..64 * 16 * 4).step_by(4) {
            a[i] = 240;
            a[i + 1] = 240;
            a[i + 2] = 240;
        }
        assert_ne!(frame_fingerprint(&a, 64, 64), frame_fingerprint(&b, 64, 64));
    }

    #[test]
    fn desktop_input_payload_masks_passwords_and_pii_and_strips_micro_frames() {
        let style = json!({ "color": "#0f172a", "backgroundColor": "#ffffff" });
        let micro = vec![json!({ "timeMs": 120, "frameId": "step_1_m0", "src": "frames/step_1_m0.jpg" })];
        let rect = Some(NormalizedRect { x: 0.2, y: 0.3, w: 0.4, h: 0.06 });

        // Password control: never leaks plaintext, always masks, drops micro frames.
        let (pw_payload, pw_sensitive) = build_desktop_input_payload(
            None,
            Some("SuperSecret123"),
            true,
            10,
            1200,
            style.clone(),
            micro.clone(),
            rect,
        );
        assert!(pw_sensitive);
        assert_eq!(pw_payload["masked"], true);
        assert_eq!(pw_payload["renderMode"], "style-typewriter");
        assert!(!pw_payload["typedText"].as_str().unwrap().contains("SuperSecret"));
        assert_eq!(pw_payload["microFrames"].as_array().unwrap().len(), 0);

        // PII (email / API key) typed into a normal Edit control is also auto-masked.
        let (pii_payload, pii_sensitive) = build_desktop_input_payload(
            Some(""),
            Some("alice@acme.dev"),
            false,
            14,
            900,
            style.clone(),
            micro.clone(),
            rect,
        );
        assert!(pii_sensitive);
        assert_eq!(pii_payload["masked"], true);
        assert_eq!(pii_payload["typedText"], "••••••••••••••");
        assert_eq!(pii_payload["microFrames"].as_array().unwrap().len(), 0);

        // Clean UIA ValuePattern text uses style-typewriter and stays editable.
        let (clean_payload, clean_sensitive) = build_desktop_input_payload(
            Some(""),
            Some("ClickVideo 2.0"),
            false,
            14,
            840,
            style.clone(),
            micro.clone(),
            rect,
        );
        assert!(!clean_sensitive);
        assert_eq!(clean_payload["masked"], false);
        assert_eq!(clean_payload["renderMode"], "style-typewriter");
        assert_eq!(clean_payload["typedText"], "ClickVideo 2.0");

        // Custom-drawn IDE/terminal where UIA ValuePattern is unavailable falls back to micro-clip.
        let (micro_payload, micro_sensitive) = build_desktop_input_payload(
            None,
            None,
            false,
            9,
            1000,
            style,
            micro,
            rect,
        );
        assert!(!micro_sensitive);
        assert_eq!(micro_payload["renderMode"], "micro-clip");
        assert_eq!(micro_payload["microFrames"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn estimate_input_style_adapts_contrast_for_light_and_dark_fields() {
        let rect = Some(NormalizedRect { x: 0.1, y: 0.2, w: 0.5, h: 0.2 });
        let dark_rgba = vec![24u8; 100 * 100 * 4];
        let dark_style = estimate_input_computed_style(&dark_rgba, 100, 100, rect);
        assert_eq!(dark_style["backgroundColor"], "#181818");
        assert_eq!(dark_style["color"], "#f8fafc");

        let light_rgba = vec![250u8; 100 * 100 * 4];
        let light_style = estimate_input_computed_style(&light_rgba, 100, 100, rect);
        assert_eq!(light_style["backgroundColor"], "#fafafa");
        assert_eq!(light_style["color"], "#0f172a");
    }
}
