use crossbeam_channel::bounded;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EngineRuntime {
    pub port: u16,
    pub token: String,
    pub workspace_dir: String,
    pub instance_id: String,
    pub pid: u32,
}

#[derive(Debug, Clone, PartialEq)]
pub enum EngineIpcMessage {
    Ready(EngineRuntime),
    Event(Value),
    Recording(Value),
}

pub fn parse_ipc_line(line: &str) -> Option<EngineIpcMessage> {
    let parsed: Value = serde_json::from_str(line.trim()).ok()?;
    match parsed.get("type").and_then(Value::as_str)? {
        "ready" => {
            let runtime: EngineRuntime = serde_json::from_value(parsed.get("runtime")?.clone()).ok()?;
            Some(EngineIpcMessage::Ready(runtime))
        }
        "event" => Some(EngineIpcMessage::Event(parsed.get("event")?.clone())),
        "recording" => Some(EngineIpcMessage::Recording(parsed)),
        _ => None,
    }
}

fn search_ancestors_for_engine(start: &Path) -> Option<PathBuf> {
    let mut current = Some(start);
    for _ in 0..8 {
        let dir = current?;
        let candidate = dir.join("packages").join("engine").join("bridge").join("serve.mjs");
        if candidate.is_file() {
            return Some(candidate);
        }
        current = dir.parent();
    }
    None
}

pub fn resolve_engine_script(resource_dir: Option<&Path>) -> Option<PathBuf> {
    if let Some(custom) = std::env::var_os("CLICKVIDEO_ENGINE_ENTRY").filter(|v| !v.is_empty()) {
        let path = PathBuf::from(custom);
        if path.is_file() {
            return Some(path);
        }
    }
    if let Some(res) = resource_dir {
        for rel in [
            "engine/bridge/serve.mjs",
            "resources/engine/bridge/serve.mjs",
            "engine/packages/engine/bridge/serve.mjs",
        ] {
            let bundled = res.join(rel);
            if bundled.is_file() {
                return Some(bundled);
            }
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for rel in [
                "resources/engine/bridge/serve.mjs",
                "resources/engine/packages/engine/bridge/serve.mjs",
            ] {
                let candidate = dir.join(rel);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
        if let Some(found) = search_ancestors_for_engine(&exe) {
            return Some(found);
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        if let Some(found) = search_ancestors_for_engine(&cwd) {
            return Some(found);
        }
    }
    search_ancestors_for_engine(Path::new(env!("CARGO_MANIFEST_DIR")))
}

pub fn resolve_node_bin(resource_dir: Option<&Path>) -> String {
    for var in ["CLICKVIDEO_NODE_PATH", "CLICKVIDEO_NODE_BIN"] {
        if let Some(custom) = std::env::var_os(var).filter(|v| !v.is_empty()) {
            return custom.to_string_lossy().into_owned();
        }
    }
    let exe_name = if cfg!(target_os = "windows") {
        "node.exe"
    } else {
        "node"
    };
    if let Some(res) = resource_dir {
        for rel in [format!("bin/{exe_name}"), format!("resources/bin/{exe_name}"), exe_name.to_string()] {
            let candidate = res.join(rel);
            if candidate.is_file() {
                return candidate.to_string_lossy().into_owned();
            }
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for rel in [format!("resources/bin/{exe_name}"), format!("bin/{exe_name}")] {
                let candidate = dir.join(rel);
                if candidate.is_file() {
                    return candidate.to_string_lossy().into_owned();
                }
            }
        }
    }
    exe_name.to_string()
}

fn resolve_config_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("CLICKVIDEO_CONFIG_DIR").filter(|v| !v.is_empty()) {
        return Some(PathBuf::from(dir));
    }
    if let Some(data_dir) = std::env::var_os("CLICKVIDEO_DATA_DIR").filter(|v| !v.is_empty()) {
        return Some(PathBuf::from(data_dir).join("engine-config"));
    }
    None
}

struct RunningEngine {
    child: Child,
    stdin: Option<ChildStdin>,
    runtime: EngineRuntime,
    workspace_dir: PathBuf,
}

impl RunningEngine {
    fn is_alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    fn shutdown(&mut self) {
        self.stdin.take();
        for _ in 0..16 {
            if matches!(self.child.try_wait(), Ok(Some(_))) {
                return;
            }
            thread::sleep(Duration::from_millis(35));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(Default)]
pub struct EngineSupervisor {
    slot: Mutex<Option<RunningEngine>>,
}

impl EngineSupervisor {
    pub fn ensure_started(
        &self,
        app: &AppHandle,
        workspace_dir: PathBuf,
    ) -> Result<EngineRuntime, String> {
        {
            let mut guard = self.slot.lock().map_err(|e| e.to_string())?;
            if let Some(running) = guard.as_mut() {
                if running.workspace_dir == workspace_dir && running.is_alive() {
                    return Ok(running.runtime.clone());
                }
                running.shutdown();
                *guard = None;
            }
        }

        let resource_dir = app.path().resource_dir().ok();
        let script = resolve_engine_script(resource_dir.as_deref()).ok_or_else(|| {
            "Local ClickVideo Engine entry (packages/engine/bridge/serve.mjs) was not found."
                .to_string()
        })?;

        let node = resolve_node_bin(resource_dir.as_deref());
        let mut cmd = Command::new(&node);
        cmd.arg(&script)
            .arg("--stdio-ipc")
            .arg("--workspace")
            .arg(&workspace_dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

        if let Some(ffmpeg) =
            crate::video_capture::resolve_ffmpeg_binary_with_resources(resource_dir.as_deref())
        {
            cmd.env("CLICKVIDEO_FFMPEG_PATH", ffmpeg);
        }
        if let Some(ffprobe) =
            crate::video_capture::resolve_ffprobe_binary_with_resources(resource_dir.as_deref())
        {
            cmd.env("CLICKVIDEO_FFPROBE_PATH", ffprobe);
        }

        if let Some(config_dir) = resolve_config_dir() {
            cmd.arg("--config-dir").arg(config_dir);
        }
        if std::env::var_os("CLICKVIDEO_DATA_DIR").is_some() {
            cmd.arg("--port").arg("0");
        }
        #[cfg(target_os = "windows")]
        {
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to start local ClickVideo Engine ({node}): {e}"))?;
        let stdin = child.stdin.take();
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Engine stdout pipe unavailable".to_string())?;

        let (ready_tx, ready_rx) = bounded::<Result<EngineRuntime, String>>(1);
        let app_handle = app.clone();
        thread::Builder::new()
            .name("clickvideo-engine-ipc".to_string())
            .spawn(move || {
                let mut reader = BufReader::new(stdout);
                let mut line = String::new();
                let mut announced = false;
                while let Ok(read) = reader.read_line(&mut line) {
                    if read == 0 {
                        break;
                    }
                    if let Some(msg) = parse_ipc_line(&line) {
                        match msg {
                            EngineIpcMessage::Ready(runtime) => {
                                announced = true;
                                let _ = ready_tx.send(Ok(runtime));
                            }
                            EngineIpcMessage::Event(event) => {
                                handle_engine_event(&app_handle, event);
                            }
                            EngineIpcMessage::Recording(request) => {
                                let result = recording_request(&app_handle, &request)
                                    .unwrap_or_else(|message| json!({"ok": false, "message": message}));
                                let reply = json!({"id": request["id"], "result": result});
                                let state = app_handle.state::<crate::AppState>();
                                if let Ok(mut guard) = state.engine.slot.lock() {
                                    if let Some(stdin) = guard.as_mut().and_then(|r| r.stdin.as_mut()) {
                                        let _ = writeln!(stdin, "{reply}");
                                    }
                                };
                            }
                        }
                    }
                    line.clear();
                }
                if !announced {
                    let _ = ready_tx.send(Err(
                        "Local ClickVideo Engine exited before becoming ready.".to_string(),
                    ));
                }
            })
            .map_err(|e| format!("Failed to spawn Engine IPC reader: {e}"))?;

        let runtime = match ready_rx.recv_timeout(Duration::from_secs(10)) {
            Ok(Ok(rt)) => rt,
            Ok(Err(err)) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(err);
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Timed out waiting for local ClickVideo Engine to start.".to_string());
            }
        };

        let mut guard = self.slot.lock().map_err(|e| e.to_string())?;
        if let Some(mut previous) = guard.take() {
            previous.shutdown();
        }
        *guard = Some(RunningEngine {
            child,
            stdin,
            runtime: runtime.clone(),
            workspace_dir,
        });
        Ok(runtime)
    }

    pub fn restart(&self, app: &AppHandle, workspace_dir: PathBuf) -> Result<EngineRuntime, String> {
        self.stop();
        self.ensure_started(app, workspace_dir)
    }

    pub fn stop(&self) {
        if let Ok(mut guard) = self.slot.lock() {
            if let Some(mut running) = guard.take() {
                running.shutdown();
            }
        }
    }
}

impl Drop for EngineSupervisor {
    fn drop(&mut self) {
        self.stop();
    }
}

fn recording_request(app: &AppHandle, request: &Value) -> Result<Value, String> {
    let state = app.state::<crate::AppState>();
    let recorder = &state.recording;
    let action = request["action"].as_str().unwrap_or_default();
    let session = request["sessionId"].as_str();
    let snapshot = match action {
        "selector" => {
            let scope = request["scope"].as_str().unwrap_or("window");
            if !matches!(scope, "window" | "display" | "region") {
                return Err("Invalid capture scope".into());
            }
            return Ok(tauri::async_runtime::block_on(crate::desktop_open_selector(
                app.clone(), Some(scope.to_owned()),
            )));
        }
        "status" => recorder.snapshot(),
        _ if session.is_none() => return Err("Missing recording session".into()),
        "pause" | "resume" => recorder.pause_session(app, action == "pause", session)?,
        "stop" => recorder.stop_session(app, session)?,
        "result" => {
            recorder.capture_session_result(session)?;
            return Ok(json!({"ok":true,"status":"queued"}));
        }
        _ => return Err("Unknown recording action".into()),
    };
    Ok(json!({"ok":true, "snapshot":snapshot}))
}

fn handle_engine_event(app: &AppHandle, event: Value) {
    let event_type = event.get("type").and_then(Value::as_str).unwrap_or("");
    match event_type {
        "project.open" => {
            crate::tray::show_main_window(app);
            let _ = app.emit("clickvideo://engine-event", &event);
        }
        "teleprompter.launch" => {
            let mode = event
                .get("mode")
                .and_then(Value::as_str)
                .unwrap_or("scene-by-scene");
            if mode == "teleprompter" {
                let project_id = event
                    .get("projectId")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let block_id = event
                    .get("blockId")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let app_clone = app.clone();
                let _ = thread::spawn(move || {
                    let _ = crate::teleprompter::show_teleprompter_for_request(
                        &app_clone,
                        project_id,
                        block_id,
                        None,
                    );
                });
            } else {
                crate::tray::show_main_window(app);
                let _ = app.emit("clickvideo://engine-event", &event);
            }
        }
        _ => {
            let _ = app.emit("clickvideo://engine-event", &event);
        }
    }
}

pub fn emit_project_open(app: &AppHandle, project_id: &str) {
    let _ = app.emit(
        "clickvideo://engine-event",
        json!({ "type": "project.open", "projectId": project_id }),
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_workspace_engine_entrypoint() {
        let script = resolve_engine_script(None).expect("serve.mjs should resolve inside repo");
        assert!(script.ends_with(Path::new("packages/engine/bridge/serve.mjs")));
        assert!(script.is_file());
    }

    #[test]
    fn parses_ready_and_event_ipc_lines() {
        let request = json!({"type":"recording", "id":"test", "action":"status"});
        assert_eq!(parse_ipc_line(&request.to_string()), Some(EngineIpcMessage::Recording(request)));
        let ready = parse_ipc_line(
            r#"{"type":"ready","runtime":{"port":17890,"token":"cv_loc_test","workspaceDir":"C:\\ws","instanceId":"abc","pid":42}}"#,
        )
        .expect("should parse ready");
        assert_eq!(
            ready,
            EngineIpcMessage::Ready(EngineRuntime {
                port: 17890,
                token: "cv_loc_test".into(),
                workspace_dir: "C:\\ws".into(),
                instance_id: "abc".into(),
                pid: 42,
            })
        );

        let ev = parse_ipc_line(r#"{"type":"event","event":{"type":"project.open","projectId":"p1"}}"#)
            .expect("should parse event");
        assert_eq!(
            ev,
            EngineIpcMessage::Event(json!({ "type": "project.open", "projectId": "p1" }))
        );
        assert!(parse_ipc_line("not json").is_none());
    }
}
