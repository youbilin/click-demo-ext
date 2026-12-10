use crate::capture::{get_virtual_screen_rect, list_capture_targets, set_window_exclude_from_capture};
use crate::workspace::sanitize_id_segment;
use crate::AppState;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder};

pub const TELEPROMPTER_WINDOW_LABEL: &str = "teleprompter";
const TELEPROMPTER_LOGICAL_WIDTH: f64 = 640.0;
const TELEPROMPTER_LOGICAL_HEIGHT: f64 = 186.0;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TeleprompterBlock {
    pub id: String,
    pub scene_id: String,
    pub text: String,
    pub cue_note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TeleprompterPayload {
    pub project_id: Option<String>,
    pub title: String,
    pub blocks: Vec<TeleprompterBlock>,
    pub active_block_id: Option<String>,
    pub font_size_px: u32,
    pub scroll_wpm: u32,
    pub mirror_text: bool,
}

impl Default for TeleprompterPayload {
    fn default() -> Self {
        Self {
            project_id: None,
            title: "Teleprompter".to_string(),
            blocks: Vec::new(),
            active_block_id: None,
            font_size_px: 26,
            scroll_wpm: 180,
            mirror_text: false,
        }
    }
}

#[derive(Default)]
pub struct TeleprompterController {
    state: Mutex<TeleprompterPayload>,
}

impl TeleprompterController {
    pub fn snapshot(&self) -> TeleprompterPayload {
        self.state
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    pub fn set(&self, next: TeleprompterPayload) {
        if let Ok(mut guard) = self.state.lock() {
            *guard = next;
        }
    }
}

fn find_project_file(workspace_dir: &Path, project_id: &str) -> Result<Option<PathBuf>, String> {
    let clean = sanitize_id_segment(project_id)?;
    if !workspace_dir.is_dir() {
        return Ok(None);
    }
    let direct = workspace_dir.join(&clean);
    for candidate in [direct.join("project.json"), direct.join("session.json")] {
        if candidate.is_file() {
            return Ok(Some(candidate));
        }
    }
    let entries = fs::read_dir(workspace_dir).map_err(|e| format!("Failed to read workspace: {e}"))?;
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        for name in ["project.json", "session.json"] {
            let file = dir.join(name);
            if !file.is_file() {
                continue;
            }
            if let Ok(raw) = fs::read_to_string(&file) {
                if let Ok(parsed) = serde_json::from_str::<Value>(&raw) {
                    let matches = parsed.get("projectId").and_then(Value::as_str) == Some(clean.as_str())
                        || parsed.get("id").and_then(Value::as_str) == Some(clean.as_str());
                    if matches {
                        return Ok(Some(file));
                    }
                }
            }
        }
    }
    Ok(None)
}

pub fn load_project_teleprompter_payload(
    workspace_dir: &Path,
    project_id: &str,
    block_id: Option<&str>,
) -> Result<TeleprompterPayload, String> {
    let Some(file) = find_project_file(workspace_dir, project_id)? else {
        return Err("Project not found for teleprompter.".to_string());
    };
    let raw = fs::read_to_string(&file).map_err(|e| format!("Failed to read project: {e}"))?;
    let parsed: Value =
        serde_json::from_str(&raw).map_err(|e| format!("Invalid project JSON: {e}"))?;

    let title = parsed
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("ClickVideo")
        .to_string();
    let tp = parsed.pointer("/script/teleprompter");
    let font_size_px = tp
        .and_then(|v| v.get("fontSizePx"))
        .and_then(Value::as_u64)
        .unwrap_or(26)
        .clamp(16, 64) as u32;
    let scroll_wpm = tp
        .and_then(|v| v.get("scrollWpm"))
        .and_then(Value::as_u64)
        .unwrap_or(180)
        .clamp(60, 420) as u32;
    let mirror_text = tp
        .and_then(|v| v.get("mirrorText"))
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let mut blocks: Vec<TeleprompterBlock> = parsed
        .pointer("/script/blocks")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|row| {
            let text = row.get("text")?.as_str()?.trim().to_string();
            if text.is_empty() {
                return None;
            }
            Some(TeleprompterBlock {
                id: row
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                scene_id: row
                    .get("sceneId")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                text,
                cue_note: row
                    .get("cueNote")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
            })
        })
        .collect();

    if blocks.is_empty() {
        let fallback_items = parsed
            .pointer("/tracks/visual")
            .and_then(Value::as_array)
            .or_else(|| parsed.get("steps").and_then(Value::as_array));
        if let Some(items) = fallback_items {
            for (idx, item) in items.iter().enumerate() {
                let text = item
                    .get("label")
                    .and_then(Value::as_str)
                    .or_else(|| item.pointer("/target/label").and_then(Value::as_str))
                    .unwrap_or("")
                    .trim();
                if text.is_empty() {
                    continue;
                }
                let sid = item
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                blocks.push(TeleprompterBlock {
                    id: format!("blk_{}", idx + 1),
                    scene_id: sid,
                    text: text.to_string(),
                    cue_note: item
                        .get("note")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string(),
                });
            }
        }
    }

    let active_block_id = block_id
        .map(str::to_string)
        .or_else(|| blocks.first().map(|b| b.id.clone()));

    Ok(TeleprompterPayload {
        project_id: Some(project_id.to_string()),
        title,
        blocks,
        active_block_id,
        font_size_px,
        scroll_wpm,
        mirror_text,
    })
}

fn apply_exclude_from_capture(window: &tauri::WebviewWindow) {
    #[cfg(target_os = "windows")]
    {
        if let Ok(hwnd) = window.hwnd() {
            let _ = set_window_exclude_from_capture(hwnd.0 as isize);
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = window;
    }
}

pub fn show_teleprompter_for_request(
    app: &AppHandle,
    project_id: Option<String>,
    block_id: Option<String>,
    custom_payload: Option<TeleprompterPayload>,
) -> Result<TeleprompterPayload, String> {
    let payload = if let Some(custom) = custom_payload {
        custom
    } else if let Some(pid) = project_id {
        let ws_path = app
            .state::<AppState>()
            .workspace
            .lock()
            .map_err(|e| e.to_string())?
            .workspace_path();
        load_project_teleprompter_payload(&ws_path, &pid, block_id.as_deref())?
    } else {
        app.state::<AppState>().teleprompter.snapshot()
    };

    app.state::<AppState>().teleprompter.set(payload.clone());

    if let Some(existing) = app.get_webview_window(TELEPROMPTER_WINDOW_LABEL) {
        apply_exclude_from_capture(&existing);
        let _ = existing.show();
        let _ = existing.emit("clickvideo://teleprompter-update", &payload);
        return Ok(payload);
    }

    let window = WebviewWindowBuilder::new(
        app,
        TELEPROMPTER_WINDOW_LABEL,
        WebviewUrl::App("overlay/teleprompter.html".into()),
    )
    .title("ClickVideo Teleprompter")
    .transparent(true)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .shadow(false)
    .resizable(true)
    .inner_size(TELEPROMPTER_LOGICAL_WIDTH, TELEPROMPTER_LOGICAL_HEIGHT)
    .visible(false)
    .build()
    .map_err(|e| format!("Failed to create teleprompter window: {e}"))?;

    let scale = window.scale_factor().unwrap_or(1.0);
    let win_w = (TELEPROMPTER_LOGICAL_WIDTH * scale).round() as i32;
    let top_margin = (14.0 * scale).round() as i32;
    let targets = list_capture_targets();
    let anchor = targets
        .monitors
        .iter()
        .find(|m| m.is_primary)
        .map(|m| (m.x, m.y, m.width))
        .unwrap_or_else(|| {
            let vs = get_virtual_screen_rect();
            (vs.x, vs.y, vs.width)
        });
    let x = anchor.0 + ((anchor.2 - win_w) / 2).max(0);
    let y = anchor.1 + top_margin;
    let _ = window.set_position(PhysicalPosition::new(x, y));

    // Apply WDA_EXCLUDEFROMCAPTURE before showing so screen capture never sees the teleprompter.
    apply_exclude_from_capture(&window);
    let _ = window.show();
    Ok(payload)
}

pub fn close_teleprompter_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(TELEPROMPTER_WINDOW_LABEL) {
        let _ = window.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn loads_script_blocks_and_rejects_traversal_project_id() {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("clickvideo-tp-{nanos}"));
        let proj = root.join("proj_demo");
        fs::create_dir_all(&proj).unwrap();
        fs::write(
            proj.join("project.json"),
            serde_json::to_vec_pretty(&json!({
                "schemaVersion": 4,
                "projectId": "proj_demo",
                "title": "Launch Demo",
                "script": {
                    "teleprompter": { "fontSizePx": 30, "scrollWpm": 210, "mirrorText": true },
                    "blocks": [
                        { "id": "b1", "sceneId": "s1", "text": "欢迎观看演示", "cueNote": "微笑" },
                        { "id": "b2", "sceneId": "s2", "text": "三秒完成导出", "cueNote": "" }
                    ]
                }
            }))
            .unwrap(),
        )
        .unwrap();

        let payload = load_project_teleprompter_payload(&root, "proj_demo", Some("b2")).unwrap();
        assert_eq!(payload.title, "Launch Demo");
        assert_eq!(payload.font_size_px, 30);
        assert_eq!(payload.scroll_wpm, 210);
        assert_eq!(payload.mirror_text, true);
        assert_eq!(payload.blocks.len(), 2);
        assert_eq!(payload.active_block_id.as_deref(), Some("b2"));
        assert!(load_project_teleprompter_payload(&root, "../escape", None).is_err());

        let _ = fs::remove_dir_all(root);
    }
}
