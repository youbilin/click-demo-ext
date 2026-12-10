use crate::capture::{
    capture_rect_rgba_scaled, capture_window_or_rect_rgba_scaled, encode_rgba_for_storage,
    get_cursor_position, get_window_rect_live, window_info_at_point, PhysicalRect,
    DEFAULT_MAX_CAPTURE_WIDTH,
};
use crate::input_hook::{now_millis, InputHookHandle, MouseButtonKind, RawInputEvent};
use crate::ocr::{blur_rgba_regions_in_place, enqueue_step_ocr, RedactionBox};
use crate::overlay::{close_hud_window, open_hud_window};
use crate::tray::show_main_window;
use crate::uia::{
    detect_local_contour_rect, normalize_uia_control_rect, query_element_at_point,
    suggest_scale_for_nrect, TargetRectSource,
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

struct ActiveRecording {
    session_id: String,
    capture_mode: String,
    paused: Arc<AtomicBool>,
    step_count: Arc<AtomicUsize>,
    initial_step_count: usize,
    continuing: bool,
    worker_tx: Sender<WorkerMsg>,
    hook: Option<InputHookHandle>,
    worker_join: Option<JoinHandle<usize>>,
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

    while let Ok(msg) = rx.recv() {
        if !matches!(&msg, WorkerMsg::Stop | WorkerMsg::RetrySave)
            && app.state::<AppState>().recording.has_pending_save() { continue; }
        match msg {
            WorkerMsg::Stop => break,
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
                    RawInputEvent::EnterAfterTyping {
                        cursor_x,
                        cursor_y,
                        timestamp_ms,
                    } => {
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
                worker_tx,
                hook: Some(hook),
                worker_join: Some(worker_join),
            });
        }

        let _ = open_hud_window(app, initial_rect);
        let snap = self.snapshot();
        let _ = app.emit("clickdemo://recording-status", &snap);
        Ok(snap)
    }

    pub fn set_paused(&self, app: &AppHandle, next_paused: bool) -> RecordingSnapshot {
        if let Ok(guard) = self.active.lock() {
            if let Some(act) = guard.as_ref() {
                if !next_paused && self.has_pending_save() {
                    let _ = act.worker_tx.try_send(WorkerMsg::RetrySave);
                } else {
                    act.paused.store(next_paused, Ordering::SeqCst);
                }
            }
        }
        let snap = self.snapshot();
        let _ = app.emit("clickdemo://recording-status", &snap);
        snap
    }

    pub fn capture_manual_result(&self) -> Result<(), String> {
        let guard = self.active.lock().map_err(|e| e.to_string())?;
        let Some(act) = guard.as_ref() else {
            return Err("No active recording".to_string());
        };
        act.worker_tx
            .try_send(WorkerMsg::CaptureResult)
            .map_err(|e| format!("Failed to queue manual capture: {e}"))
    }

    pub fn undo_last_step(&self) -> Result<(), String> {
        let guard = self.active.lock().map_err(|e| e.to_string())?;
        let Some(act) = guard.as_ref() else {
            return Err("No active recording".to_string());
        };
        if act.step_count.load(Ordering::SeqCst) <= act.initial_step_count { return Err("No new steps to undo".into()); }
        act.worker_tx
            .try_send(WorkerMsg::UndoLast)
            .map_err(|e| format!("Failed to queue undo: {e}"))
    }

    pub fn stop_recording(&self, app: &AppHandle) -> RecordingSnapshot {
        let taken = self
            .active
            .lock()
            .ok()
            .and_then(|mut guard| guard.take());

        let Some(mut active) = taken else {
            close_hud_window(app);
            return RecordingSnapshot::default();
        };

        if let Some(hook) = active.hook.take() {
            hook.stop();
        }
        if self.has_pending_save() { let _ = active.worker_tx.send(WorkerMsg::RetrySave); }
        let _ = active.worker_tx.send(WorkerMsg::Stop);
        let final_steps = active
            .worker_join
            .take()
            .and_then(|j| j.join().ok())
            .unwrap_or_else(|| active.step_count.load(Ordering::SeqCst));

        let session_id = active.session_id.clone();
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
                        if let Ok(mut message) = self.storage_error.lock() { *message = error; }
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
            session_id: if discarded { None } else { Some(session_id.clone()) },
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
}
