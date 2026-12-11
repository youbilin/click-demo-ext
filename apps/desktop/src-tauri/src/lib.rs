pub mod audio_capture;
pub mod capture;
pub mod drag;
pub mod engine;
pub mod input_hook;
pub mod ocr;
pub mod overlay;
pub mod session;
pub mod teleprompter;
pub mod tray;
pub mod uia;
pub mod video_capture;
pub mod wgc_capture;
pub mod workspace;

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use capture::list_capture_targets;
use engine::EngineSupervisor;
use overlay::{close_selector_overlay, open_selector_overlay};
use serde_json::{json, Value};
use session::{CaptureTarget, RecordingController};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow, WindowEvent};
use teleprompter::{close_teleprompter_window, show_teleprompter_for_request, TeleprompterController, TeleprompterPayload};
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_updater::{Update, UpdaterExt};
use tauri_plugin_global_shortcut::{Shortcut, ShortcutState};
use tray::{
    apply_autostart, open_folder_in_explorer, register_shortcut, reregister_shortcut, setup_tray,
    show_main_window, trigger_toggle_recording_flow, TrayMenuHandles,
};
use workspace::{DesktopConfigPatch, ProjectEntry, ProjectGuard, WorkspaceStore};

pub struct AppState {
    pub workspace: Mutex<WorkspaceStore>,
    pub recording: RecordingController,
    pub engine: EngineSupervisor,
    pub teleprompter: TeleprompterController,
    pub is_quitting: AtomicBool,
    pub tray_items: Mutex<Option<TrayMenuHandles>>,
    pub shortcut_warnings: Mutex<Vec<String>>,
}

#[derive(Default)]
struct UpdateState {
    pending: Mutex<Option<Update>>,
    installing: AtomicBool,
}

#[tauri::command]
async fn desktop_check_update(app: AppHandle) -> Value {
    let updates = app.state::<UpdateState>();
    let result = match app.updater() {
        Ok(updater) => updater.check().await,
        Err(error) => return json!({ "ok": false, "message": error.to_string() }),
    };
    match result {
        Ok(update) => {
            let metadata = update.as_ref().map(|update| json!({ "version": update.version, "currentVersion": update.current_version }));
            match updates.pending.lock() {
                Ok(mut pending) => { *pending = update; json!({ "ok": true, "update": metadata }) },
                Err(error) => json!({ "ok": false, "message": error.to_string() }),
            }
        }
        Err(error) => json!({ "ok": false, "reason": "update_check_failed", "message": error.to_string() }),
    }
}

#[tauri::command]
async fn desktop_install_update(app: AppHandle) -> Value {
    let state = app.state::<AppState>();
    let updates = app.state::<UpdateState>();
    if state.recording.is_recording() { return json!({ "ok": false, "message": "Finish recording before installing an update." }); }
    if updates.installing.swap(true, Ordering::SeqCst) { return json!({ "ok": false, "message": "An update is already installing." }); }
    let update = updates.pending.lock().ok().and_then(|mut pending| pending.take());
    let Some(update) = update else {
        updates.installing.store(false, Ordering::SeqCst);
        return json!({ "ok": false, "message": "Check for updates first." });
    };
    let mut downloaded = 0usize;
    let mut last_emit = std::time::Instant::now();
    let result = update.download_and_install(|chunk, total| {
        downloaded += chunk;
        if last_emit.elapsed().as_millis() >= 100 {
            let _ = app.emit("clickdemo://update-progress", json!({ "stage": "downloading", "downloaded": downloaded, "total": total }));
            last_emit = std::time::Instant::now();
        }
    }, || { let _ = app.emit("clickdemo://update-progress", json!({ "stage": "installing" })); }).await;
    updates.installing.store(false, Ordering::SeqCst);
    match result {
        Ok(_) => json!({ "ok": true }),
        Err(error) => {
            if let Ok(mut pending) = updates.pending.lock() { *pending = Some(update); }
            json!({ "ok": false, "message": error.to_string() })
        }
    }
}

fn is_local_app_url(url: &tauri::Url) -> bool {
    url.username().is_empty() && url.password().is_none() && url.port().is_none()
        && match url.scheme() {
            "tauri" => url.host_str() == Some("localhost"),
            "http" | "https" => url.host_str() == Some("tauri.localhost"),
            _ => false,
        }
}

#[tauri::command]
fn desktop_ping(state: State<'_, AppState>) -> Value {
    let config = state.workspace.lock().map(|ws| ws.config()).ok();
    let recovery = state.workspace.lock().map(|ws| ws.recovery_report()).ok();
    let warnings = state
        .shortcut_warnings
        .lock()
        .map(|w| w.clone())
        .unwrap_or_default();
    json!({
        "ok": true,
        "desktop": true,
        "brand": "ClickVideo",
        "platform": std::env::consts::OS,
        "config": config,
        "shortcutWarnings": warnings,
        "recovery": recovery,
        "version": env!("CARGO_PKG_VERSION"),
    })
}

#[tauri::command]
fn desktop_get_config(state: State<'_, AppState>) -> Value {
    let warnings = state
        .shortcut_warnings
        .lock()
        .map(|w| w.clone())
        .unwrap_or_default();
    match state.workspace.lock() {
        Ok(ws) => json!({ "ok": true, "config": ws.config(), "shortcutWarnings": warnings, "version": env!("CARGO_PKG_VERSION") }),
        Err(e) => json!({ "ok": false, "reason": "lock_error", "message": e.to_string() }),
    }
}

#[tauri::command]
fn desktop_set_config(
    app: AppHandle,
    state: State<'_, AppState>,
    patch: DesktopConfigPatch,
) -> Value {
    let prev = match state.workspace.lock() {
        Ok(ws) => ws.config(),
        Err(e) => return json!({ "ok": false, "reason": "lock_error", "message": e.to_string() }),
    };

    if let Some(enabled) = patch.autostart {
        if let Err(err) = apply_autostart(&app, enabled) {
            return json!({ "ok": false, "reason": "autostart_error", "message": err });
        }
    }

    if let Some(ref next_shortcut) = patch.record_shortcut {
        if let Err(err) = reregister_shortcut(&app, &prev.record_shortcut, next_shortcut) {
            return json!({ "ok": false, "reason": "shortcut_error", "message": err });
        }
        if let Ok(mut w) = state.shortcut_warnings.lock() {
            w.retain(|msg| !msg.contains(&prev.record_shortcut));
        }
    }

    if let Some(ref next_cap_shortcut) = patch.capture_result_shortcut {
        if let Err(err) =
            reregister_shortcut(&app, &prev.capture_result_shortcut, next_cap_shortcut)
        {
            return json!({ "ok": false, "reason": "shortcut_error", "message": err });
        }
        if let Ok(mut w) = state.shortcut_warnings.lock() {
            w.retain(|msg| !msg.contains(&prev.capture_result_shortcut));
        }
    }

    let updated = match state.workspace.lock() {
        Ok(mut ws) => match ws.update_config(patch) {
            Ok(cfg) => cfg,
            Err(err) => return json!({ "ok": false, "reason": "config_error", "message": err }),
        },
        Err(e) => return json!({ "ok": false, "reason": "lock_error", "message": e.to_string() }),
    };

    if let Ok(handles) = state.tray_items.lock() {
        if let Some(h) = handles.as_ref() {
            let _ = h.close_to_tray.set_checked(updated.close_to_tray);
            let _ = h.autostart.set_checked(updated.autostart);
        }
    }

    if updated.workspace_dir != prev.workspace_dir {
        let _ = app.emit("clickdemo://workspace-changed", &updated);
        ocr::resume_pending_jobs(app.clone());
        let app_clone = app.clone();
        let next_ws = std::path::PathBuf::from(&updated.workspace_dir);
        let _ = std::thread::spawn(move || {
            let _ = app_clone.state::<AppState>().engine.restart(&app_clone, next_ws);
        });
    }

    json!({ "ok": true, "config": updated })
}

#[tauri::command]
async fn desktop_pick_workspace_dir(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    let current_dir = state
        .workspace
        .lock()
        .map(|ws| ws.workspace_path())
        .unwrap_or_default();

    let picked = tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new().set_title("选择 ClickVideo 工作区目录");
        if current_dir.is_dir() {
            dialog = dialog.set_directory(current_dir);
        }
        dialog.pick_folder()
    })
    .await
    .map_err(|e| format!("Dialog task failed: {e}"))?;

    let Some(folder) = picked else {
        return Ok(json!({ "ok": false, "cancelled": true }));
    };

    let updated = state
        .workspace
        .lock()
        .map_err(|e| e.to_string())?
        .update_config(DesktopConfigPatch {
            workspace_dir: Some(folder.to_string_lossy().into_owned()),
            ..Default::default()
        })?;

    let _ = app.emit("clickdemo://workspace-changed", &updated);
    ocr::resume_pending_jobs(app.clone());
    let app_clone = app.clone();
    let next_ws = std::path::PathBuf::from(&updated.workspace_dir);
    let _ = std::thread::spawn(move || {
        let _ = app_clone.state::<AppState>().engine.restart(&app_clone, next_ws);
    });
    Ok(json!({ "ok": true, "config": updated }))
}

#[tauri::command]
fn desktop_open_workspace_folder(state: State<'_, AppState>) -> Value {
    let dir = match state.workspace.lock() {
        Ok(ws) => ws.workspace_path(),
        Err(e) => return json!({ "ok": false, "message": e.to_string() }),
    };
    match open_folder_in_explorer(&dir) {
        Ok(()) => json!({ "ok": true, "path": dir.to_string_lossy() }),
        Err(err) => json!({ "ok": false, "message": err }),
    }
}

#[tauri::command]
async fn desktop_save_file(
    filename: String,
    base64: String,
    _mime: Option<String>,
) -> Result<Value, String> {
    let bytes = BASE64
        .decode(base64.trim())
        .map_err(|e| format!("Invalid export payload: {e}"))?;
    let safe_name = std::path::Path::new(&filename)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("clickvideo-export")
        .to_string();

    let saved_path = tauri::async_runtime::spawn_blocking(move || {
        let target = rfd::FileDialog::new().set_file_name(&safe_name).save_file();
        let Some(path) = target else {
            return Ok(None);
        };
        std::fs::write(&path, &bytes).map_err(|e| format!("Failed to write file: {e}"))?;
        Ok::<Option<std::path::PathBuf>, String>(Some(path))
    })
    .await
    .map_err(|e| format!("Save file dialog task failed: {e}"))??;

    match saved_path {
        Some(path) => Ok(json!({ "ok": true, "path": path.to_string_lossy() })),
        None => Ok(json!({ "ok": false, "cancelled": true })),
    }
}

#[derive(serde::Deserialize)]
struct MarkdownExportAsset {
    filename: String,
    base64: String,
}

#[tauri::command]
async fn desktop_export_markdown_bundle(
    slug: String,
    markdown: String,
    assets: Vec<MarkdownExportAsset>,
) -> Result<Value, String> {
    let clean_slug: String = slug
        .chars()
        .filter(|c| c.is_alphanumeric() || *c == '-' || *c == '_' || *c >= '\u{4e00}')
        .take(64)
        .collect();
    let final_slug = if clean_slug.is_empty() {
        "clickvideo-tutorial".to_string()
    } else {
        clean_slug
    };

    let mut decoded_assets: Vec<(String, Vec<u8>)> = Vec::with_capacity(assets.len());
    for asset in assets {
        let safe_name = std::path::Path::new(&asset.filename)
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| format!("Invalid asset filename: {}", asset.filename))?
            .to_string();
        let bytes = BASE64
            .decode(asset.base64.trim())
            .map_err(|e| format!("Invalid base64 for {safe_name}: {e}"))?;
        decoded_assets.push((safe_name, bytes));
    }

    let exported = tauri::async_runtime::spawn_blocking(move || {
        let Some(parent_dir) = rfd::FileDialog::new()
            .set_title("选择导出 Markdown 博客包的目录")
            .pick_folder()
        else {
            return Ok(None);
        };
        let bundle_dir = parent_dir.join(&final_slug);
        let assets_dir = bundle_dir.join("assets");
        std::fs::create_dir_all(&assets_dir)
            .map_err(|e| format!("Failed to create export folder: {e}"))?;
        let md_path = bundle_dir.join(format!("{final_slug}.md"));
        std::fs::write(&md_path, markdown.as_bytes())
            .map_err(|e| format!("Failed to write Markdown file: {e}"))?;
        for (name, bytes) in &decoded_assets {
            std::fs::write(assets_dir.join(name), bytes)
                .map_err(|e| format!("Failed to write asset {name}: {e}"))?;
        }
        Ok::<Option<(std::path::PathBuf, std::path::PathBuf, usize)>, String>(Some((
            bundle_dir,
            md_path,
            decoded_assets.len(),
        )))
    })
    .await
    .map_err(|e| format!("Markdown export dialog task failed: {e}"))??;

    match exported {
        Some((bundle_dir, md_path, count)) => Ok(json!({
            "ok": true,
            "dir": bundle_dir.to_string_lossy(),
            "markdownPath": md_path.to_string_lossy(),
            "assetCount": count,
        })),
        None => Ok(json!({ "ok": false, "cancelled": true })),
    }
}

#[tauri::command]
async fn desktop_list_capture_targets() -> Value {
    let snap = tauri::async_runtime::spawn_blocking(list_capture_targets)
        .await
        .unwrap_or_else(|_| list_capture_targets());
    json!({ "ok": true, "targets": snap })
}

#[tauri::command]
async fn desktop_open_selector(app: AppHandle, mode: Option<String>) -> Value {
    open_selector_for_recording(app, mode, Value::Null).await
}

async fn open_selector_for_recording(app: AppHandle, mode: Option<String>, options: Value) -> Value {
    let app_clone = app.clone();
    let mode_str = mode.unwrap_or_else(|| "window".to_string());
    match tauri::async_runtime::spawn_blocking(move || {
        let state = app_clone.state::<AppState>();
        if state.recording.is_recording() {
            return json!({
                "ok": false,
                "status": "already_recording",
                "message": "Recording is already in progress."
            });
        }
        if let Err(error) = state.recording.prepare_recording(&app_clone, options) {
            return json!({ "ok": false, "status": "error", "message": error });
        }
        match open_selector_overlay(&app_clone, &mode_str) {
            Ok(()) => json!({ "ok": true, "status": "selecting" }),
            Err(err) => {
                state.recording.clear_recording_intent();
                json!({ "ok": false, "status": "error", "message": err })
            },
        }
    })
    .await
    {
        Ok(val) => val,
        Err(err) => json!({ "ok": false, "status": "error", "message": err.to_string() }),
    }
}

#[tauri::command]
async fn desktop_cancel_selector(app: AppHandle) -> Value {
    let app_clone = app.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        app_clone.state::<AppState>().recording.clear_recording_intent();
        close_selector_overlay(&app_clone, true);
    })
    .await;
    json!({ "ok": true })
}

#[tauri::command]
async fn desktop_confirm_capture_target(
    app: AppHandle,
    target: CaptureTarget,
    recording_mode: Option<String>,
    capture_system_audio: Option<bool>,
) -> Value {
    let app_clone = app.clone();
    match tauri::async_runtime::spawn_blocking(move || {
        close_selector_overlay(&app_clone, false);
        let state = app_clone.state::<AppState>();
        let result = if recording_mode.as_deref() == Some("video") {
            state
                .recording
                .start_video_recording(&app_clone, target, capture_system_audio.unwrap_or(true))
        } else {
            state.recording.start_recording(&app_clone, target)
        };
        match result {
            Ok(snap) => json!({ "ok": true, "snapshot": snap }),
            Err(err) => {
                show_main_window(&app_clone);
                json!({ "ok": false, "message": err })
            }
        }
    })
    .await
    {
        Ok(val) => val,
        Err(err) => json!({ "ok": false, "message": err.to_string() }),
    }
}

#[tauri::command]
async fn desktop_start_recording(app: AppHandle, options: Option<Value>) -> Value {
    let mode = options
        .as_ref()
        .and_then(|v| v.get("mode"))
        .and_then(Value::as_str)
        .map(str::to_string);
    open_selector_for_recording(app, mode, options.unwrap_or(Value::Null)).await
}

#[tauri::command]
async fn desktop_stop_recording(app: AppHandle) -> Value {
    let app_clone = app.clone();
    match tauri::async_runtime::spawn_blocking(move || {
        let state = app_clone.state::<AppState>();
        let snap = state.recording.stop_recording(&app_clone);
        json!({ "ok": true, "snapshot": snap })
    })
    .await
    {
        Ok(val) => val,
        Err(err) => json!({ "ok": false, "message": err.to_string() }),
    }
}

#[tauri::command]
async fn desktop_toggle_recording(app: AppHandle) -> Value {
    trigger_toggle_recording_flow(&app);
    json!({ "ok": true })
}

#[tauri::command]
fn desktop_pause_recording(app: AppHandle, state: State<'_, AppState>) -> Value {
    let snap = state.recording.set_paused(&app, true);
    json!({ "ok": true, "snapshot": snap })
}

#[tauri::command]
fn desktop_resume_recording(app: AppHandle, state: State<'_, AppState>) -> Value {
    let snap = state.recording.set_paused(&app, false);
    json!({ "ok": true, "snapshot": snap })
}

#[tauri::command]
fn desktop_capture_result_step(state: State<'_, AppState>) -> Value {
    match state.recording.capture_manual_result() {
        Ok(()) => json!({ "ok": true }),
        Err(err) => json!({ "ok": false, "message": err }),
    }
}

#[tauri::command]
fn desktop_undo_last_step(state: State<'_, AppState>) -> Value {
    match state.recording.undo_last_step() {
        Ok(()) => json!({ "ok": true }),
        Err(err) => json!({ "ok": false, "message": err }),
    }
}

#[tauri::command]
fn desktop_start_hud_drag(window: WebviewWindow) -> Value {
    match window.start_dragging() {
        Ok(()) => json!({ "ok": true }),
        Err(err) => json!({ "ok": false, "message": err.to_string() }),
    }
}

#[tauri::command]
fn desktop_get_recording_status(state: State<'_, AppState>) -> Value {
    json!({ "ok": true, "snapshot": state.recording.snapshot() })
}

#[tauri::command]
async fn desktop_engine_runtime(app: AppHandle) -> Result<Value, String> {
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app_clone.state::<AppState>();
        let workspace_dir = state
            .workspace
            .lock()
            .map_err(|e| e.to_string())?
            .workspace_path();
        let runtime = state.engine.ensure_started(&app_clone, workspace_dir)?;
        serde_json::to_value(runtime).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Engine task failed: {e}"))?
}

#[tauri::command]
async fn desktop_restart_engine(app: AppHandle) -> Result<Value, String> {
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app_clone.state::<AppState>();
        let workspace_dir = state
            .workspace
            .lock()
            .map_err(|e| e.to_string())?
            .workspace_path();
        let runtime = state.engine.restart(&app_clone, workspace_dir)?;
        serde_json::to_value(runtime).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Engine restart failed: {e}"))?
}

#[tauri::command]
async fn desktop_teleprompter_show(
    app: AppHandle,
    project_id: Option<String>,
    block_id: Option<String>,
    payload: Option<TeleprompterPayload>,
) -> Result<Value, String> {
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = show_teleprompter_for_request(&app_clone, project_id, block_id, payload)?;
        Ok::<Value, String>(json!({ "ok": true, "payload": state }))
    })
    .await
    .map_err(|e| format!("Teleprompter task failed: {e}"))?
}

#[tauri::command]
async fn desktop_teleprompter_hide(app: AppHandle) -> Value {
    let app_clone = app.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        close_teleprompter_window(&app_clone);
    })
    .await;
    json!({ "ok": true })
}

#[tauri::command]
fn desktop_teleprompter_state(state: State<'_, AppState>) -> Value {
    json!({ "ok": true, "payload": state.teleprompter.snapshot() })
}

#[tauri::command]
fn desktop_start_teleprompter_drag(window: WebviewWindow) -> Value {
    match window.start_dragging() {
        Ok(()) => json!({ "ok": true }),
        Err(err) => json!({ "ok": false, "message": err.to_string() }),
    }
}

#[tauri::command]
async fn desktop_drag_export(
    app: AppHandle,
    project_id: String,
    src: String,
) -> Result<Value, String> {
    let workspace_dir = app
        .state::<AppState>()
        .workspace
        .lock()
        .map_err(|e| e.to_string())?
        .workspace_path();
    let target = drag::resolve_safe_export_file(&workspace_dir, &project_id, &src)?;
    let (tx, rx) = crossbeam_channel::bounded::<Result<(), String>>(1);
    std::thread::Builder::new()
        .name("clickvideo-ole-drag".to_string())
        .spawn(move || {
            let _ = tx.send(drag::start_native_file_drag(&target));
        })
        .map_err(|e| format!("Failed to spawn drag thread: {e}"))?;
    tauri::async_runtime::spawn_blocking(move || {
        rx.recv()
            .map_err(|e| format!("Drag thread failed: {e}"))?
            .map(|()| json!({ "ok": true }))
    })
    .await
    .map_err(|e| format!("Drag task failed: {e}"))?
}

#[tauri::command]
fn desktop_reveal_export(
    state: State<'_, AppState>,
    project_id: String,
    src: String,
) -> Result<Value, String> {
    let workspace_dir = state
        .workspace
        .lock()
        .map_err(|e| e.to_string())?
        .workspace_path();
    let target = drag::resolve_safe_export_file(&workspace_dir, &project_id, &src)?;
    drag::reveal_file_in_explorer(&target)?;
    Ok(json!({ "ok": true, "path": target.to_string_lossy() }))
}

#[tauri::command]
async fn desktop_quit_app(app: AppHandle) -> Value {
    let app_clone = app.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let state = app_clone.state::<AppState>();
        let _ = state.recording.stop_recording(&app_clone);
        close_teleprompter_window(&app_clone);
        state.engine.stop();
        state.is_quitting.store(true, Ordering::SeqCst);
        app_clone.exit(0);
    })
    .await;
    json!({ "ok": true })
}

#[tauri::command]
fn workspace_get_settings(state: State<'_, AppState>) -> Value {
    match state.workspace.lock().and_then(|ws| Ok(ws.get_settings())) {
        Ok(Ok(settings)) => json!({ "ok": true, "settings": settings }),
        Ok(Err(err)) => json!({ "ok": false, "reason": "fs_error", "message": err }),
        Err(e) => json!({ "ok": false, "reason": "lock_error", "message": e.to_string() }),
    }
}

#[tauri::command]
fn workspace_set_settings(state: State<'_, AppState>, patch: Value) -> Value {
    match state
        .workspace
        .lock()
        .and_then(|ws| Ok(ws.set_settings(patch)))
    {
        Ok(Ok(settings)) => json!({ "ok": true, "settings": settings }),
        Ok(Err(err)) => json!({ "ok": false, "reason": "fs_error", "message": err }),
        Err(e) => json!({ "ok": false, "reason": "lock_error", "message": e.to_string() }),
    }
}

#[tauri::command]
fn workspace_list_sessions(state: State<'_, AppState>) -> Value {
    match state.workspace.lock().and_then(|ws| Ok(ws.list_sessions())) {
        Ok(Ok(sessions)) => json!({ "ok": true, "sessions": sessions }),
        Ok(Err(err)) => json!({ "ok": false, "reason": "fs_error", "message": err }),
        Err(e) => json!({ "ok": false, "reason": "lock_error", "message": e.to_string() }),
    }
}

#[tauri::command]
fn workspace_list_project_versions(state: State<'_, AppState>, id: String) -> Value {
    match state.workspace.lock().and_then(|ws| Ok(ws.list_project_versions(&id))) {
        Ok(Ok(versions)) => json!({ "ok": true, "versions": versions }),
        Ok(Err(err)) => json!({ "ok": false, "reason": "fs_error", "message": err }),
        Err(e) => json!({ "ok": false, "reason": "lock_error", "message": e.to_string() }),
    }
}

#[tauri::command]
fn workspace_commit_project(state: State<'_, AppState>, guard: Option<ProjectGuard>, entries: Vec<ProjectEntry>) -> Value {
    match state.workspace.lock().and_then(|ws| Ok(ws.commit_project(guard, entries))) {
        Ok(Ok(session)) => json!({ "ok": true, "session": session }),
        Ok(Err(err)) => json!({ "ok": false, "reason": "fs_error", "message": err }),
        Err(e) => json!({ "ok": false, "reason": "lock_error", "message": e.to_string() }),
    }
}

#[tauri::command]
fn workspace_storage_usage(state: State<'_, AppState>) -> Value {
    match state.workspace.lock().and_then(|ws| Ok(ws.storage_usage())) {
        Ok(Ok(usage)) => json!({ "ok": true, "usage": usage }),
        Ok(Err(err)) => json!({ "ok": false, "reason": "fs_error", "message": err }),
        Err(e) => json!({ "ok": false, "reason": "lock_error", "message": e.to_string() }),
    }
}

#[tauri::command]
fn workspace_get_session(state: State<'_, AppState>, id: String) -> Value {
    match state.workspace.lock().and_then(|ws| Ok(ws.get_session(&id))) {
        Ok(Ok(Some(session))) => json!({ "ok": true, "session": session }),
        Ok(Ok(None)) => json!({ "ok": false, "reason": "not_found" }),
        Ok(Err(err)) => json!({ "ok": false, "reason": "fs_error", "message": err }),
        Err(e) => json!({ "ok": false, "reason": "lock_error", "message": e.to_string() }),
    }
}

#[tauri::command]
fn workspace_get_session_frames(state: State<'_, AppState>, id: String) -> Value {
    match state
        .workspace
        .lock()
        .and_then(|ws| Ok(ws.get_session_frames(&id)))
    {
        Ok(Ok(frames)) => json!({ "ok": true, "frames": frames }),
        Ok(Err(err)) => json!({ "ok": false, "reason": "fs_error", "message": err }),
        Err(e) => json!({ "ok": false, "reason": "lock_error", "message": e.to_string() }),
    }
}

#[tauri::command]
fn workspace_get_session_frame_urls(state: State<'_, AppState>, id: String) -> Value {
    match state
        .workspace
        .lock()
        .and_then(|ws| Ok(ws.get_session_frame_urls(&id)))
    {
        Ok(Ok(frames)) => json!({ "ok": true, "frames": frames }),
        Ok(Err(err)) => json!({ "ok": false, "reason": "fs_error", "message": err }),
        Err(e) => json!({ "ok": false, "reason": "lock_error", "message": e.to_string() }),
    }
}

#[tauri::command]
fn workspace_get_frame(state: State<'_, AppState>, id: String) -> Value {
    match state.workspace.lock().and_then(|ws| Ok(ws.get_frame(&id))) {
        Ok(Ok(Some(frame))) => json!({ "ok": true, "frame": frame }),
        Ok(Ok(None)) => json!({ "ok": false, "reason": "not_found" }),
        Ok(Err(err)) => json!({ "ok": false, "reason": "fs_error", "message": err }),
        Err(e) => json!({ "ok": false, "reason": "lock_error", "message": e.to_string() }),
    }
}

#[tauri::command]
fn workspace_save_session(state: State<'_, AppState>, session: Value) -> Value {
    match state
        .workspace
        .lock()
        .and_then(|ws| Ok(ws.save_studio_session(session)))
    {
        Ok(Ok(saved)) => json!({ "ok": true, "session": saved }),
        Ok(Err(err)) => json!({ "ok": false, "reason": "fs_error", "message": err }),
        Err(e) => json!({ "ok": false, "reason": "lock_error", "message": e.to_string() }),
    }
}

#[tauri::command]
fn workspace_cleanup_storage(state: State<'_, AppState>) -> Value {
    match state.workspace.lock() {
        Ok(ws) => match ws.cleanup_orphans() {
            Ok(cleanup) => json!({ "ok": true, "cleanup": cleanup }),
            Err(error) => json!({ "ok": false, "message": error }),
        },
        Err(error) => json!({ "ok": false, "message": error.to_string() }),
    }
}

#[tauri::command]
fn workspace_delete_session(state: State<'_, AppState>, id: String) -> Value {
    match state
        .workspace
        .lock()
        .and_then(|ws| Ok(ws.delete_session(&id)))
    {
        Ok(Ok(deleted)) => json!({ "ok": true, "deleted": deleted }),
        Ok(Err(err)) => json!({ "ok": false, "reason": "fs_error", "message": err }),
        Err(e) => json!({ "ok": false, "reason": "lock_error", "message": e.to_string() }),
    }
}

#[tauri::command]
fn workspace_save_frame(
    state: State<'_, AppState>,
    session_id: String,
    step_id: String,
    data_url: String,
    previous_frame_id: Option<String>,
) -> Value {
    match state.workspace.lock().and_then(|ws| {
        Ok(ws.save_frame(
            &session_id,
            &step_id,
            &data_url,
            previous_frame_id.as_deref(),
        ))
    }) {
        Ok(Ok(frame_id)) => json!({ "ok": true, "frameId": frame_id }),
        Ok(Err(err)) => json!({ "ok": false, "reason": "fs_error", "message": err }),
        Err(e) => json!({ "ok": false, "reason": "lock_error", "message": e.to_string() }),
    }
}

#[tauri::command]
fn workspace_delete_frame(
    state: State<'_, AppState>,
    id: String,
    session_id: Option<String>,
    step_id: Option<String>,
) -> Value {
    match state.workspace.lock().and_then(|ws| {
        Ok(ws.delete_frame(&id, session_id.as_deref(), step_id.as_deref()))
    }) {
        Ok(Ok(deleted)) => json!({ "ok": true, "deleted": deleted }),
        Ok(Err(err)) => json!({ "ok": false, "reason": "fs_error", "message": err }),
        Err(e) => json!({ "ok": false, "reason": "lock_error", "message": e.to_string() }),
    }
}

#[tauri::command]
fn workspace_delete_session_frames(state: State<'_, AppState>, id: String) -> Value {
    match state
        .workspace
        .lock()
        .and_then(|ws| Ok(ws.delete_session_frames(&id)))
    {
        Ok(Ok(deleted)) => json!({ "ok": true, "deleted": deleted }),
        Ok(Err(err)) => json!({ "ok": false, "reason": "fs_error", "message": err }),
        Err(e) => json!({ "ok": false, "reason": "lock_error", "message": e.to_string() }),
    }
}

#[tauri::command]
fn workspace_clear(state: State<'_, AppState>) -> Value {
    match state.workspace.lock().and_then(|ws| Ok(ws.clear_all())) {
        Ok(Ok(())) => json!({ "ok": true }),
        Ok(Err(err)) => json!({ "ok": false, "reason": "fs_error", "message": err }),
        Err(e) => json!({ "ok": false, "reason": "lock_error", "message": e.to_string() }),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let store = WorkspaceStore::new_default().expect("failed to initialize ClickVideo workspace");
    let initial_config = store.config();

    tauri::Builder::default()
        .register_uri_scheme_protocol("clickvideo", |ctx, request| {
            let origin = request.headers().get("Origin").and_then(|value| value.to_str().ok());
            let trusted_origin = origin.is_none_or(|origin| matches!(origin, "http://tauri.localhost" | "https://tauri.localhost" | "tauri://localhost"));
            if ctx.webview_label() != "main" || !trusted_origin {
                return tauri::http::Response::builder().status(403).body(Vec::new()).unwrap();
            }
            let cors_origin = origin.unwrap_or("http://tauri.localhost");
            let path = request.uri().path();
            let segments: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
            if segments.len() == 3 && segments[0] == "frame" {
                let sid = segments[1];
                let step_id = segments[2];
                let state = ctx.app_handle().state::<AppState>();
                let found = state
                    .workspace
                    .lock()
                    .ok()
                    .and_then(|ws| ws.get_frame_raw_bytes(sid, step_id).ok())
                    .flatten();
                if let Some((mime, bytes)) = found {
                    if let Ok(resp) = tauri::http::Response::builder()
                        .status(200)
                        .header("Content-Type", mime)
                        .header("Access-Control-Allow-Origin", cors_origin)
                        .header("X-Content-Type-Options", "nosniff")
                        .header("Cache-Control", "no-store")
                        .body(bytes)
                    {
                        return resp;
                    }
                }
            }
            tauri::http::Response::builder()
                .status(404)
                .header("Access-Control-Allow-Origin", cors_origin)
                .body(Vec::new())
                .unwrap()
        })
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .plugin(tauri::plugin::Builder::<tauri::Wry, ()>::new("local-navigation")
            .on_navigation(|_webview, url| is_local_app_url(url))
            .build())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec![]),
        ))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    let state = app.state::<AppState>();
                    let (rec_str, cap_str) = state
                        .workspace
                        .lock()
                        .map(|ws| {
                            let cfg = ws.config();
                            (cfg.record_shortcut, cfg.capture_result_shortcut)
                        })
                        .unwrap_or_else(|_| ("Alt+Shift+R".to_string(), "Alt+Shift+S".to_string()));

                    let is_capture_result = cap_str
                        .trim()
                        .parse::<Shortcut>()
                        .map(|s| s == *shortcut)
                        .unwrap_or(false);
                    if is_capture_result && state.recording.is_recording() {
                        let _ = state.recording.capture_manual_result();
                        return;
                    }

                    let is_record = rec_str
                        .trim()
                        .parse::<Shortcut>()
                        .map(|s| s == *shortcut)
                        .unwrap_or(true);
                    if is_record {
                        trigger_toggle_recording_flow(app);
                    }
                })
                .build(),
        )
        .manage(AppState {
            workspace: Mutex::new(store),
            recording: RecordingController::default(),
            engine: EngineSupervisor::default(),
            teleprompter: TeleprompterController::default(),
            is_quitting: AtomicBool::new(false),
            tray_items: Mutex::new(None),
            shortcut_warnings: Mutex::new(Vec::new()),
        })
        .manage(UpdateState::default())
        .setup(move |app| {
            let handle = app.handle();
            let lite_ui = std::env::var("CLICKVIDEO_DESKTOP_UI")
                .map(|v| v.eq_ignore_ascii_case("lite"))
                .unwrap_or(false);
            if lite_ui {
                if let Some(main) = handle.get_webview_window("main") {
                    if let Ok(url) = "http://tauri.localhost/studio/studio.html".parse() {
                        let _ = main.navigate(url);
                    }
                }
            } else {
                let bg_handle = handle.clone();
                let bg_ws = std::path::PathBuf::from(&initial_config.workspace_dir);
                let _ = std::thread::Builder::new()
                    .name("clickvideo-engine-boot".to_string())
                    .spawn(move || {
                        if let Err(err) = bg_handle.state::<AppState>().engine.ensure_started(&bg_handle, bg_ws) {
                            eprintln!("[ClickVideo] Engine boot notice: {err}");
                        }
                    });
            }
            ocr::resume_pending_jobs(handle.clone());
            let tray_handles = setup_tray(handle, &initial_config)?;
            if let Ok(mut guard) = app.state::<AppState>().tray_items.lock() {
                *guard = Some(tray_handles);
            }
            let mut warnings = Vec::new();
            if let Err(err) = register_shortcut(handle, &initial_config.record_shortcut) {
                eprintln!("[ClickVideo] record shortcut warning: {err}");
                warnings.push(format!("{} ({err})", initial_config.record_shortcut));
            }
            if let Err(err) = register_shortcut(handle, &initial_config.capture_result_shortcut) {
                eprintln!("[ClickVideo] result shortcut warning: {err}");
                warnings.push(format!("{} ({err})", initial_config.capture_result_shortcut));
            }
            if !warnings.is_empty() {
                if let Ok(mut guard) = app.state::<AppState>().shortcut_warnings.lock() {
                    *guard = warnings;
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<AppState>();
                if state.is_quitting.load(Ordering::SeqCst) {
                    return;
                }
                let close_to_tray = state
                    .workspace
                    .lock()
                    .map(|ws| ws.config().close_to_tray)
                    .unwrap_or(true);
                if close_to_tray {
                    api.prevent_close();
                    let _ = window.hide();
                    let _ = window.emit("clickdemo://window-hidden", ());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            desktop_ping,
            desktop_check_update,
            desktop_install_update,
            desktop_get_config,
            desktop_set_config,
            desktop_pick_workspace_dir,
            desktop_open_workspace_folder,
            desktop_save_file,
            desktop_export_markdown_bundle,
            desktop_list_capture_targets,
            desktop_open_selector,
            desktop_cancel_selector,
            desktop_confirm_capture_target,
            desktop_start_recording,
            desktop_stop_recording,
            desktop_toggle_recording,
            desktop_pause_recording,
            desktop_resume_recording,
            desktop_capture_result_step,
            desktop_undo_last_step,
            desktop_start_hud_drag,
            desktop_get_recording_status,
            desktop_engine_runtime,
            desktop_restart_engine,
            desktop_teleprompter_show,
            desktop_teleprompter_hide,
            desktop_teleprompter_state,
            desktop_start_teleprompter_drag,
            desktop_drag_export,
            desktop_reveal_export,
            desktop_quit_app,
            workspace_get_settings,
            workspace_set_settings,
            workspace_list_sessions,
            workspace_list_project_versions,
            workspace_commit_project,
            workspace_storage_usage,
            workspace_cleanup_storage,
            workspace_get_session,
            workspace_get_session_frames,
            workspace_get_session_frame_urls,
            workspace_get_frame,
            workspace_save_session,
            workspace_delete_session,
            workspace_save_frame,
            workspace_delete_frame,
            workspace_delete_session_frames,
            workspace_clear,
        ])
        .run(tauri::generate_context!())
        .expect("error while running ClickVideo desktop");
}
