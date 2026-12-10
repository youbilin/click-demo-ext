use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const IMAGE_EXTENSIONS: &[(&str, &str)] = &[
    ("webp", "image/webp"),
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
];

/// Portable keys are never used as Windows filenames (after/micro keys contain ':').
fn step_frame_assets(step: &Value) -> Vec<(String, Option<String>, Option<usize>)> {
    let Some(id) = step["id"].as_str() else { return vec![] };
    let before = if step["captureStatus"].as_str() == Some("missing") && step["frameId"].is_null() {
        None
    } else { Some(step["frameId"].as_str().unwrap_or(id).to_string()) };
    let mut assets = vec![
        (id.to_string(), before, None),
        (format!("{id}:after"), step["afterFrameId"].as_str().map(str::to_string), None),
    ];
    if let Some(frames) = step["input"]["microFrames"].as_array() {
        assets.extend(frames.iter().enumerate().map(|(index, frame)| (
            format!("{id}:micro:{index}"), frame["frameId"].as_str().map(str::to_string), Some(index),
        )));
    }
    assets
}

fn set_step_frame_asset(step: &mut Value, key: &str, index: Option<usize>, frame_id: &str, ext: &str) {
    let source = json!(format!("frames/{frame_id}.{ext}"));
    if let Some(index) = index {
        step["input"]["microFrames"][index]["frameId"] = json!(frame_id);
        step["input"]["microFrames"][index]["src"] = source;
    } else {
        let after = key.ends_with(":after");
        step[if after { "afterFrameId" } else { "frameId" }] = json!(frame_id);
        if !step["frame"].is_object() { step["frame"] = json!({ "before": null, "after": null }); }
        step["frame"][if after { "after" } else { "before" }] = source;
    }
}

fn sync_capture_assets(session: &mut Value) {
    let steps: HashMap<String, Value> = session["steps"].as_array().into_iter().flatten()
        .filter_map(|step| step["id"].as_str().map(|id| (id.to_string(), step.clone()))).collect();
    if let Some(scenes) = session.get_mut("tracks").and_then(|tracks| tracks.get_mut("visual")).and_then(Value::as_array_mut) {
        for scene in scenes.iter_mut().filter(|scene| scene["type"] == "capture-step") {
            if let Some(step) = scene["id"].as_str().and_then(|id| steps.get(id)) {
                for field in ["frameId", "afterFrameId", "frame", "input"] {
                    if let Some(value) = step.get(field) { scene[field] = value.clone(); }
                }
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopConfig {
    pub workspace_dir: String,
    pub close_to_tray: bool,
    pub autostart: bool,
    pub record_shortcut: String,
    pub capture_result_shortcut: String,
}

impl DesktopConfig {
    pub fn with_workspace_dir(workspace_dir: PathBuf) -> Self {
        Self {
            workspace_dir: workspace_dir.to_string_lossy().into_owned(),
            close_to_tray: true,
            autostart: false,
            record_shortcut: "Alt+Shift+R".to_string(),
            capture_result_shortcut: "Alt+Shift+S".to_string(),
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopConfigPatch {
    pub workspace_dir: Option<String>,
    pub close_to_tray: Option<bool>,
    pub autostart: Option<bool>,
    pub record_shortcut: Option<String>,
    pub capture_result_shortcut: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameRecord {
    pub id: String,
    pub session_id: String,
    pub step_id: String,
    pub mime: String,
    pub data_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageUsage {
    pub sessions: usize,
    pub frames: usize,
    pub bytes: u64,
    pub workspace_dir: String,
}

pub struct WorkspaceStore {
    config_file: PathBuf,
    config: DesktopConfig,
    recovery: RecoveryReport,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryReport {
    pub recovered_projects: Vec<String>,
    pub interrupted_projects: Vec<String>,
    pub warnings: Vec<String>,
}

#[derive(Deserialize)]
pub struct ProjectGuard {
    id: String,
    base: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectEntry {
    session: Value,
    #[serde(default)]
    frames: HashMap<String, String>,
    #[serde(default)]
    replace_frames: bool,
}

fn default_workspace_dir() -> PathBuf {
    if let Some(docs) = dirs::document_dir() {
        return docs.join("ClickVideo");
    }
    if let Some(home) = dirs::home_dir() {
        return home.join("Documents").join("ClickVideo");
    }
    PathBuf::from("ClickVideo")
}

fn default_config_file() -> PathBuf {
    if let Some(cfg) = dirs::config_dir() {
        return cfg.join("ClickVideo").join("app-config.json");
    }
    default_workspace_dir().join("app-config.json")
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn default_studio_settings() -> Value {
    json!({
        "autoRedact": true,
        "captureFrames": true,
        "webpQuality": 0.82,
        "defaultScale": 1.55,
        "motion": "smooth",
        "embedAutoplay": false
    })
}

/// Validates ID segments used in file and folder names to prevent path traversal.
pub fn sanitize_id_segment(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed != raw {
        return Err("Identifier must not be empty or have leading/trailing whitespace.".to_string());
    }
    if raw.len() > 128 {
        return Err("Identifier exceeds maximum length.".to_string());
    }
    if raw == "." || raw == ".." || raw.ends_with('.') {
        return Err("Identifier cannot be '.' or '..'.".to_string());
    }
    for ch in raw.chars() {
        if ch.is_control()
            || matches!(
                ch,
                '/' | '\\' | ':' | '<' | '>' | '"' | '|' | '?' | '*'
            )
        {
            return Err(format!("Identifier contains forbidden character: {ch}"));
        }
    }
    Ok(raw.to_string())
}

/// Generates a Windows-safe, human-readable folder name `<slug>_<shortId>`.
pub fn slugify_folder_name(title: &str, session_id: &str) -> String {
    let mut slug = String::new();
    let mut prev_dash = false;
    for ch in title.chars() {
        let keep = ch.is_ascii_alphanumeric() || ('\u{4e00}'..='\u{9fff}').contains(&ch);
        if keep {
            slug.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
        if slug.chars().count() >= 40 {
            break;
        }
    }
    let slug = slug.trim_matches('-');
    let slug = if slug.is_empty() { "untitled-demo" } else { slug };

    let tail: String = session_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .collect();
    let short: String = if tail.chars().count() > 8 {
        let count = tail.chars().count();
        tail.chars().skip(count - 8).collect()
    } else if tail.is_empty() {
        "demo".to_string()
    } else {
        tail
    };
    format!("{slug}_{short}")
}

fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create directory: {e}"))?;
    }
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("data");
    let tmp = path.with_file_name(format!(".{file_name}.{}.tmp", std::process::id()));
    let mut file = fs::File::create(&tmp).map_err(|e| format!("Failed to create temp file: {e}"))?;
    file.write_all(bytes).and_then(|_| file.sync_all())
        .map_err(|e| format!("Failed to flush temp file: {e}"))?;
    drop(file);
    if let Err(err) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Failed to replace target file: {err}"));
    }
    Ok(())
}

fn parse_image_data_url(data_url: &str) -> Result<(&'static str, &'static str, Vec<u8>), String> {
    let rest = data_url
        .strip_prefix("data:")
        .ok_or_else(|| "Invalid data URL prefix".to_string())?;
    let (meta, payload) = rest
        .split_once(',')
        .ok_or_else(|| "Malformed data URL missing comma".to_string())?;
    let meta_lower = meta.to_ascii_lowercase();
    if !meta_lower.contains(";base64") {
        return Err("Only base64 image data URLs are supported".to_string());
    }
    let mime_raw = meta_lower.split(';').next().unwrap_or("");
    let (ext, mime) = match mime_raw {
        "image/webp" => ("webp", "image/webp"),
        "image/png" => ("png", "image/png"),
        "image/jpeg" | "image/jpg" => ("jpg", "image/jpeg"),
        other => return Err(format!("Unsupported image MIME type: {other}")),
    };
    let bytes = BASE64
        .decode(payload.trim())
        .map_err(|e| format!("Failed to decode base64 frame: {e}"))?;
    Ok((ext, mime, bytes))
}

fn mime_for_path(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    IMAGE_EXTENSIONS
        .iter()
        .find(|(e, _)| *e == ext)
        .map(|(_, mime)| *mime)
}

fn remove_matching_frame_files(frames_dir: &Path, stem: &str, keep_ext: Option<&str>) {
    for (ext, _) in IMAGE_EXTENSIONS {
        if keep_ext == Some(*ext) {
            continue;
        }
        let candidate = frames_dir.join(format!("{stem}.{ext}"));
        if candidate.is_file() {
            let _ = fs::remove_file(candidate);
        }
    }
}

impl WorkspaceStore {
    pub fn new_default() -> Result<Self, String> {
        if let Some(root) = std::env::var_os("CLICKVIDEO_DATA_DIR").filter(|path| !path.is_empty()) {
            let root = PathBuf::from(root);
            return Self::new_with_paths(root.join("app-config.json"), root.join("projects"));
        }
        Self::new_with_paths(default_config_file(), default_workspace_dir())
    }

    pub fn new_with_paths(
        config_file: PathBuf,
        default_workspace_dir: PathBuf,
    ) -> Result<Self, String> {
        let mut config = DesktopConfig::with_workspace_dir(default_workspace_dir);
        if config_file.is_file() {
            if let Ok(raw) = fs::read_to_string(&config_file) {
                if let Ok(parsed) = serde_json::from_str::<DesktopConfigPatch>(&raw) {
                    if let Some(dir) = parsed.workspace_dir.filter(|d| !d.trim().is_empty()) {
                        config.workspace_dir = dir;
                    }
                    if let Some(v) = parsed.close_to_tray {
                        config.close_to_tray = v;
                    }
                    if let Some(v) = parsed.autostart {
                        config.autostart = v;
                    }
                    if let Some(s) = parsed.record_shortcut.filter(|v| !v.trim().is_empty()) {
                        config.record_shortcut = s;
                    }
                    if let Some(s) = parsed
                        .capture_result_shortcut
                        .filter(|v| !v.trim().is_empty())
                    {
                        config.capture_result_shortcut = s;
                    }
                }
            }
        }
        let mut store = Self {
            config_file,
            config,
            recovery: RecoveryReport::default(),
        };
        store.ensure_workspace_dir()?;
        store.persist_config()?;
        store.recover_workspace();
        Ok(store)
    }

    pub fn config(&self) -> DesktopConfig {
        self.config.clone()
    }

    pub fn recovery_report(&self) -> RecoveryReport {
        self.recovery.clone()
    }

    /// Replay only our durable capture journal; retain broken files for manual recovery.
    fn recover_workspace(&mut self) {
        let Ok(entries) = fs::read_dir(self.workspace_path()) else { return };
        for entry in entries.flatten() {
            let dir = entry.path();
            if !dir.is_dir() { continue; }
            let file = dir.join("session.json");
            let backup = dir.join("session.previous.json");
            let read_session = |path: &Path| -> Option<Value> {
                let value: Value = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
                sanitize_id_segment(value.get("id")?.as_str()?).ok()?;
                value.get("steps")?.as_array()?;
                Some(value)
            };
            let mut session = read_session(&file);
            if session.is_none() && file.exists() {
                if let Some(previous) = read_session(&backup) {
                    let result = serde_json::to_vec_pretty(&previous).map_err(|e| e.to_string())
                        .and_then(|bytes| atomic_write(&file, &bytes));
                    if result.is_ok() {
                        self.recovery.recovered_projects.push(previous["id"].as_str().unwrap_or("").into());
                        session = Some(previous);
                    }
                }
            }
            let Some(mut session) = session else {
                if file.exists() { self.recovery.warnings.push(format!("Could not recover {}", dir.display())); }
                continue;
            };
            let id = session["id"].as_str().unwrap_or("").to_string();
            let journal = dir.join(".capture-pending.json");
            if journal.is_file() {
                let replay = (|| -> Result<Value, String> {
                    let pending: Value = serde_json::from_slice(&fs::read(&journal).map_err(|e| e.to_string())?)
                        .map_err(|e| e.to_string())?;
                    if pending["session"]["id"].as_str() != Some(id.as_str()) { return Err("Capture journal project mismatch".into()); }
                    let step_id = pending["stepId"].as_str().ok_or("Capture journal is missing a step")?;
                    sanitize_id_segment(step_id)?;
                    let committed = session["steps"].as_array().is_some_and(|steps| steps.iter().any(|step| step["id"].as_str() == Some(step_id)));
                    if committed {
                        fs::remove_file(&journal).map_err(|e| e.to_string())?;
                        return Ok(session.clone());
                    }
                    if pending["baseUpdatedAt"] != session["updatedAt"] {
                        return Err("Project changed after the interrupted capture; review the retained journal".into());
                    }
                    let data_url = pending["dataUrl"].as_str().ok_or("Capture journal is missing its image")?;
                    self.save_frame(&id, step_id, data_url, None)?;
                    let mut next = pending["session"].clone();
                    merge_finished_ocr(&mut next, &session);
                    let saved = self.save_session(next)?;
                    fs::remove_file(&journal).map_err(|e| e.to_string())?;
                    Ok(saved)
                })();
                match replay {
                    Ok(saved) => { session = saved; self.recovery.recovered_projects.push(id.clone()); }
                    Err(error) => self.recovery.warnings.push(format!("{id}: {error}")),
                }
            }
            if matches!(session["recordingState"].as_str(), Some("recording" | "paused")) {
                session["recordingState"] = json!("interrupted");
                match self.save_session(session) {
                    Ok(_) => self.recovery.interrupted_projects.push(id),
                    Err(error) => self.recovery.warnings.push(error),
                }
            }
        }
    }

    pub fn workspace_path(&self) -> PathBuf {
        PathBuf::from(&self.config.workspace_dir)
    }

    fn ensure_workspace_dir(&self) -> Result<PathBuf, String> {
        let dir = self.workspace_path();
        fs::create_dir_all(&dir)
            .map_err(|e| format!("Failed to create workspace directory {}: {e}", dir.display()))?;
        Ok(dir)
    }

    fn persist_config(&self) -> Result<(), String> {
        let json = serde_json::to_vec_pretty(&self.config)
            .map_err(|e| format!("Failed to serialize app config: {e}"))?;
        atomic_write(&self.config_file, &json)
    }

    pub fn update_config(&mut self, patch: DesktopConfigPatch) -> Result<DesktopConfig, String> {
        if let Some(dir) = patch.workspace_dir {
            let trimmed = dir.trim();
            if trimmed.is_empty() {
                return Err("workspaceDir cannot be empty".to_string());
            }
            let target = PathBuf::from(trimmed);
            fs::create_dir_all(&target).map_err(|e| {
                format!("Failed to access workspace directory {}: {e}", target.display())
            })?;
            self.config.workspace_dir = target.to_string_lossy().into_owned();
        }
        if let Some(close_to_tray) = patch.close_to_tray {
            self.config.close_to_tray = close_to_tray;
        }
        if let Some(autostart) = patch.autostart {
            self.config.autostart = autostart;
        }
        if let Some(shortcut) = patch.record_shortcut {
            let trimmed = shortcut.trim();
            if !trimmed.is_empty() {
                self.config.record_shortcut = trimmed.to_string();
            }
        }
        if let Some(shortcut) = patch.capture_result_shortcut {
            let trimmed = shortcut.trim();
            if !trimmed.is_empty() {
                self.config.capture_result_shortcut = trimmed.to_string();
            }
        }
        self.persist_config()?;
        Ok(self.config.clone())
    }

    pub fn get_settings(&self) -> Result<Value, String> {
        let mut settings = default_studio_settings();
        let file = self.workspace_path().join("workspace.json");
        if file.is_file() {
            if let Ok(raw) = fs::read_to_string(&file) {
                if let Ok(Value::Object(extra)) = serde_json::from_str::<Value>(&raw) {
                    if let Some(base) = settings.as_object_mut() {
                        for (k, v) in extra {
                            base.insert(k, v);
                        }
                    }
                }
            }
        }
        Ok(settings)
    }

    pub fn set_settings(&self, patch: Value) -> Result<Value, String> {
        self.ensure_workspace_dir()?;
        let mut settings = self.get_settings()?;
        if let (Some(base), Value::Object(patch_map)) = (settings.as_object_mut(), patch) {
            for (k, v) in patch_map {
                base.insert(k, v);
            }
        }
        let file = self.workspace_path().join("workspace.json");
        let json = serde_json::to_vec_pretty(&settings)
            .map_err(|e| format!("Failed to serialize workspace settings: {e}"))?;
        atomic_write(&file, &json)?;
        Ok(settings)
    }

    fn find_project_dir_by_session_id(&self, session_id: &str) -> Result<Option<PathBuf>, String> {
        let clean_id = sanitize_id_segment(session_id)?;
        let ws = self.workspace_path();
        if !ws.is_dir() {
            return Ok(None);
        }
        let entries = fs::read_dir(&ws).map_err(|e| format!("Failed to read workspace: {e}"))?;
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let session_file = path.join("session.json");
            if !session_file.is_file() {
                continue;
            }
            if let Ok(raw) = fs::read_to_string(&session_file) {
                if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(&raw) {
                    if map.get("id").and_then(Value::as_str) == Some(clean_id.as_str()) {
                        return Ok(Some(path));
                    }
                }
            }
        }
        let fallback = ws.join(&clean_id);
        if fallback.is_dir() {
            return Ok(Some(fallback));
        }
        Ok(None)
    }

    pub fn list_sessions(&self) -> Result<Vec<Value>, String> {
        self.list_project_rows(None)
    }

    pub fn list_project_versions(&self, id: &str) -> Result<Vec<Value>, String> {
        self.list_project_rows(Some(id))
    }

    fn list_project_rows(&self, history_of: Option<&str>) -> Result<Vec<Value>, String> {
        let ws = self.workspace_path();
        if !ws.is_dir() {
            return Ok(Vec::new());
        }
        let mut items: Vec<(u64, Value)> = Vec::new();
        let entries = fs::read_dir(&ws).map_err(|e| format!("Failed to scan workspace: {e}"))?;
        for entry in entries.flatten() {
            let folder = entry.path();
            if !folder.is_dir() {
                continue;
            }
            let session_file = folder.join("session.json");
            if !session_file.is_file() {
                continue;
            }
            let Ok(raw) = fs::read_to_string(&session_file) else {
                continue;
            };
            let Ok(Value::Object(map)) = serde_json::from_str::<Value>(&raw) else {
                continue;
            };
            if map.get("historyOf").and_then(Value::as_str) != history_of {
                continue;
            }
            let Some(steps) = map.get("steps").and_then(Value::as_array) else {
                continue;
            };
            let Some(id) = map.get("id").and_then(Value::as_str) else {
                continue;
            };
            let region_count: usize = steps
                .iter()
                .map(|step| {
                    step.get("regions")
                        .and_then(Value::as_array)
                        .map(|arr| arr.len())
                        .unwrap_or(0)
                })
                .sum();
            let updated_at = map.get("updatedAt").and_then(Value::as_u64).unwrap_or(0);
            let created_at = map.get("createdAt").and_then(Value::as_u64).unwrap_or(updated_at);
            let summary = json!({
                "id": id,
                "title": map.get("title").and_then(Value::as_str).unwrap_or("Untitled Demo"),
                "projectId": map.get("projectId"),
                "revisionId": map.get("revisionId"),
                "archivedAt": map.get("archivedAt").and_then(Value::as_u64).filter(|value| *value > 0),
                "updatedAt": updated_at,
                "createdAt": created_at,
                "stepCount": steps.len(),
                "viewport": map.get("viewport").cloned().unwrap_or_else(|| json!({ "width": 1280, "height": 800 })),
                "siteUrl": map.get("siteUrl").and_then(Value::as_str).unwrap_or(""),
                "regionCount": region_count,
                "folderPath": folder.to_string_lossy(),
            });
            items.push((updated_at, summary));
        }
        items.sort_by(|a, b| b.0.cmp(&a.0));
        Ok(items.into_iter().map(|(_, v)| v).collect())
    }

    pub fn get_session(&self, id: &str) -> Result<Option<Value>, String> {
        let Some(project_dir) = self.find_project_dir_by_session_id(id)? else {
            return Ok(None);
        };
        let session_file = project_dir.join("session.json");
        if !session_file.is_file() {
            return Ok(None);
        }
        let raw = fs::read_to_string(&session_file)
            .map_err(|e| format!("Failed to read session.json: {e}"))?;
        let parsed: Value = serde_json::from_str(&raw)
            .map_err(|e| format!("Invalid session.json content: {e}"))?;
        Ok(Some(parsed))
    }

    pub fn save_session(&self, mut session: Value) -> Result<Value, String> {
        self.ensure_workspace_dir()?;
        let obj = session
            .as_object_mut()
            .ok_or_else(|| "Session payload must be a JSON object".to_string())?;
        let id = obj
            .get("id")
            .and_then(Value::as_str)
            .ok_or_else(|| "Session missing id".to_string())?
            .to_string();
        let clean_id = sanitize_id_segment(&id)?;
        // Never persist inline base64 frames inside session.json.
        obj.remove("frames");
        if obj.get("updatedAt").and_then(Value::as_u64).unwrap_or(0) == 0 {
            obj.insert("updatedAt".to_string(), json!(now_millis()));
        }

        let title = obj
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("Untitled Demo");

        let project_dir = match self.find_project_dir_by_session_id(&clean_id)? {
            Some(existing) => existing,
            None => {
                let ws = self.workspace_path();
                let base_name = slugify_folder_name(title, &clean_id);
                let mut candidate = ws.join(&base_name);
                let mut suffix = 2usize;
                while candidate.exists() {
                    candidate = ws.join(format!("{base_name}_{suffix}"));
                    suffix += 1;
                }
                candidate
            }
        };

        sync_capture_assets(&mut session);
        fs::create_dir_all(project_dir.join("frames"))
            .map_err(|e| format!("Failed to create frames directory: {e}"))?;
        let json = serde_json::to_vec_pretty(&session)
            .map_err(|e| format!("Failed to serialize session: {e}"))?;
        let session_file = project_dir.join("session.json");
        if let Ok(previous) = fs::read(&session_file) {
            if serde_json::from_slice::<Value>(&previous).is_ok() {
                atomic_write(&project_dir.join("session.previous.json"), &previous)?;
            }
        }
        atomic_write(&session_file, &json)?;
        Ok(session)
    }

    /// The journal is flushed before the frame and metadata; retries are idempotent.
    pub fn save_capture_step(&self, session_id: &str, mut step: Value, data_url: &str, width: u32, height: u32)
        -> Result<(Value, usize, usize), String> {
        parse_image_data_url(data_url)?;
        let mut latest = self.get_session(session_id)?.ok_or("Recording project is missing")?;
        let base_updated_at = latest["updatedAt"].as_u64().unwrap_or(0);
        let step_id = step.get("id").and_then(Value::as_str).ok_or("Step is missing its ID")?.to_string();
        sanitize_id_segment(&step_id)?;
        let steps = latest.get_mut("steps").and_then(Value::as_array_mut).ok_or("Recording is missing steps")?;
        if let Some(index) = steps.iter().position(|row| row["id"].as_str() == Some(&step_id)) {
            let count = steps.len();
            return Ok((latest, index, count));
        }
        if steps.len() >= crate::session::MAX_STEPS { return Err("Recording step limit reached".into()); }
        step["frameId"] = json!(step_id);
        step["captureStatus"] = json!("ready");
        let index = steps.len();
        steps.push(step);
        let count = steps.len();
        latest["viewport"] = json!({ "width": width, "height": height });
        latest["updatedAt"] = json!(now_millis().max(base_updated_at.saturating_add(1)));
        latest["recordingState"] = json!("recording");
        let dir = self.find_project_dir_by_session_id(session_id)?.ok_or("Recording folder is missing")?;
        let journal = dir.join(".capture-pending.json");
        let pending = json!({ "session": latest, "stepId": step_id, "dataUrl": data_url, "baseUpdatedAt": base_updated_at });
        atomic_write(&journal, &serde_json::to_vec(&pending).map_err(|e| e.to_string())?)?;
        self.save_frame(session_id, &step_id, data_url, None)?;
        let saved = self.save_session(latest)?;
        // If cleanup fails, recovery recognizes the already committed step on next launch.
        let _ = fs::remove_file(journal);
        Ok((saved, index, count))
    }

    pub fn pending_ocr_steps(&self) -> Result<Vec<(String, String)>, String> {
        let mut jobs = Vec::new();
        for item in self.list_sessions()? {
            let Some(id) = item.get("id").and_then(Value::as_str) else { continue };
            let Some(session) = self.get_session(id)? else { continue };
            if let Some(steps) = session.get("steps").and_then(Value::as_array) {
                jobs.extend(steps.iter().filter_map(|step| {
                    if step.get("ocrStatus")?.as_str()? != "pending" {
                        return None;
                    }
                    Some((id.to_string(), step.get("id")?.as_str()?.to_string()))
                }));
            }
        }
        Ok(jobs)
    }

    pub fn save_studio_session(&self, mut session: Value) -> Result<Value, String> {
        if let Some(id) = session.get("id").and_then(Value::as_str) {
            if let Some(current) = self.get_session(id)? {
                merge_finished_ocr(&mut session, &current);
            }
        }
        self.save_session(session)
    }

    pub fn commit_project(
        &self,
        guard: Option<ProjectGuard>,
        entries: Vec<ProjectEntry>,
    ) -> Result<Value, String> {
        let current = if let Some(guard) = &guard {
            let session = self.get_session(&guard.id)?;
            let Some(session) = session.filter(|session| {
                let revision = session.get("revisionId").and_then(Value::as_str);
                session.get("historyOf").and_then(Value::as_str).is_none()
                    && revision == guard.base.get("revisionId").and_then(Value::as_str)
                    && ((revision.is_some() && guard.base.get("exact").and_then(Value::as_bool) != Some(true))
                        || session.get("updatedAt").and_then(Value::as_u64).unwrap_or(0)
                            == guard.base.get("updatedAt").and_then(Value::as_u64).unwrap_or(0))
            }) else {
                return Err("The local project changed. Reopen it and try again.".into());
            };
            Some(session)
        } else {
            None
        };

        let mut created = Vec::new();
        let mut staged = Vec::new();
        let mut saved = None;
        let mut ids = std::collections::HashSet::new();
        let result = (|| {
            let count = entries.len();
            for (index, entry) in entries.into_iter().enumerate() {
                let mut session = entry.session;
                let id = session.get("id").and_then(Value::as_str)
                    .ok_or("Session missing id")?.to_string();
                sanitize_id_segment(&id)?;
                if !ids.insert(id.clone()) {
                    return Err("Duplicate project write.".into());
                }
                let updating = guard.as_ref().is_some_and(|guard| guard.id == id);
                if updating && index + 1 != count {
                    return Err("The active project must be written last.".into());
                }
                if !updating {
                    if self.find_project_dir_by_session_id(&id)?.is_some() {
                        return Err("A local project already uses this ID.".into());
                    }
                    if let Some(parent) = session.get("historyOf").and_then(Value::as_str) {
                        if guard.as_ref().map(|guard| guard.id.as_str()) != Some(parent)
                            || self.list_project_versions(parent)?.iter()
                                .any(|row| row.get("revisionId") == session.get("revisionId")) {
                            return Err("This version has already been saved.".into());
                        }
                    } else if let Some(project_id) = session.get("projectId").and_then(Value::as_str) {
                        if self.list_sessions()?.iter().any(|row| {
                            row.get("projectId").and_then(Value::as_str) == Some(project_id)
                        }) {
                            return Err("This project already exists. Reopen the import preview.".into());
                        }
                    }
                    created.push(id.clone());
                }
                let steps = session.get_mut("steps").and_then(Value::as_array_mut)
                    .ok_or("Session is missing steps")?;
                for step in steps {
                    let step_id = step.get("id").and_then(Value::as_str).ok_or("Step missing id")?.to_string();
                    for (key, previous, micro_index) in step_frame_assets(step) {
                    if let Some(data_url) = entry.frames.get(&key) {
                        // Replacements get a fresh file. Until metadata commits, readers still
                        // resolve the old file; failed writes and process crashes preserve it.
                        let frame_stem = if updating || key != step_id {
                            format!("frame_{:x}_{}", SystemTime::now().duration_since(UNIX_EPOCH).map_err(|e| e.to_string())?.as_nanos(), staged.len())
                        } else { step_id.clone() };
                        let (ext, _, _) = parse_image_data_url(data_url)?;
                        let frame = self.save_frame(&id, &frame_stem, data_url, None)?;
                        if updating {
                            staged.push((id.clone(), frame.clone()));
                        }
                        set_step_frame_asset(step, &key, micro_index, &frame, ext);
                    } else if entry.replace_frames && previous.is_some() && (key != step_id || step["frameId"].is_string()) {
                        return Err("A project screenshot is missing.".into());
                    }
                    }
                }
                if updating && !entry.replace_frames {
                    if let Some(ref current) = current {
                        merge_finished_ocr(&mut session, current);
                    }
                }
                let session = self.save_session(session)?;
                // Old assets belong to the previous metadata/undo baseline. The orphan
                // collector removes them only after no retained version references them.
                saved = Some(session);
            }
            saved.ok_or_else(|| "No project change was supplied.".into())
        })();

        if result.is_err() {
            for (id, frame) in staged {
                if let Ok(Some(dir)) = self.find_project_dir_by_session_id(&id) {
                    remove_matching_frame_files(&dir.join("frames"), &frame, None);
                }
            }
            for id in created {
                let _ = self.remove_project(&id);
            }
        }
        result
    }

    pub fn delete_session(&self, id: &str) -> Result<bool, String> {
        let history = self.list_project_versions(id)?;
        let removed = self.remove_project(id)?;
        for row in history {
            if let Some(version_id) = row.get("id").and_then(Value::as_str) {
                self.remove_project(version_id)?;
            }
        }
        Ok(removed)
    }

    fn remove_project(&self, id: &str) -> Result<bool, String> {
        let Some(project_dir) = self.find_project_dir_by_session_id(id)? else {
            return Ok(false);
        };
        if project_dir.is_dir() {
            fs::remove_dir_all(&project_dir)
                .map_err(|e| format!("Failed to delete session directory: {e}"))?;
            return Ok(true);
        }
        Ok(false)
    }

    pub fn save_frame(
        &self,
        session_id: &str,
        step_id: &str,
        data_url: &str,
        previous_frame_id: Option<&str>,
    ) -> Result<String, String> {
        let clean_session = sanitize_id_segment(session_id)?;
        let clean_step = sanitize_id_segment(step_id)?;
        let (ext, _mime, bytes) = parse_image_data_url(data_url)?;

        self.ensure_workspace_dir()?;
        let project_dir = match self.find_project_dir_by_session_id(&clean_session)? {
            Some(dir) => dir,
            None => self.workspace_path().join(&clean_session),
        };
        let frames_dir = project_dir.join("frames");
        fs::create_dir_all(&frames_dir)
            .map_err(|e| format!("Failed to create frames directory: {e}"))?;

        let frame_path = frames_dir.join(format!("{clean_step}.{ext}"));
        atomic_write(&frame_path, &bytes)?;

        if let Some(prev) = previous_frame_id {
            if let Ok(clean_prev) = sanitize_id_segment(prev) {
                if clean_prev != clean_step {
                    remove_matching_frame_files(&frames_dir, &clean_prev, None);
                }
            }
        }
        remove_matching_frame_files(&frames_dir, &clean_step, Some(ext));

        Ok(clean_step)
    }

    pub fn get_session_frames(&self, session_id: &str) -> Result<HashMap<String, String>, String> {
        let mut out = HashMap::new();
        let Some(project_dir) = self.find_project_dir_by_session_id(session_id)? else {
            return Ok(out);
        };
        let frames_dir = project_dir.join("frames");
        if !frames_dir.is_dir() {
            return Ok(out);
        }
        let entries =
            fs::read_dir(&frames_dir).map_err(|e| format!("Failed to read frames dir: {e}"))?;
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(mime) = mime_for_path(&path) else {
                continue;
            };
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            let Ok(bytes) = fs::read(&path) else {
                continue;
            };
            out.insert(
                stem.to_string(),
                format!("data:{mime};base64,{}", BASE64.encode(bytes)),
            );
        }
        let session = self.get_session(session_id)?.ok_or("Project metadata is missing")?;
        let mut mapped = HashMap::new();
        if let Some(steps) = session["steps"].as_array() {
            for step in steps {
                for (key, frame_id, _) in step_frame_assets(step) {
                    if let Some(image) = frame_id.as_ref().and_then(|id| out.get(id)) { mapped.insert(key, image.clone()); }
                }
            }
        }
        Ok(mapped)
    }

    /// Returns lightweight custom-protocol frame URLs (`http://clickvideo.localhost/frame/<sid>/<step>?v=<mtime>`)
    /// so Studio can load frames lazily with zero Base64 JSON IPC overhead.
    pub fn get_session_frame_urls(
        &self,
        session_id: &str,
    ) -> Result<std::collections::BTreeMap<String, String>, String> {
        let mut out = std::collections::BTreeMap::new();
        let clean_sid = sanitize_id_segment(session_id)?;
        let Some(project_dir) = self.find_project_dir_by_session_id(&clean_sid)? else {
            return Ok(out);
        };
        let frames_dir = project_dir.join("frames");
        if !frames_dir.is_dir() {
            return Ok(out);
        }
        for entry in fs::read_dir(&frames_dir).map_err(|e| format!("Failed to read frames: {e}"))? {
            let Ok(entry) = entry else { continue };
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            if mime_for_path(&path).is_none() {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            let ver = fs::metadata(&path)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis())
                .unwrap_or(0);
            out.insert(
                stem.to_string(),
                format!("http://clickvideo.localhost/frame/{clean_sid}/{stem}?v={ver}"),
            );
        }
        let session = self.get_session(&clean_sid)?.ok_or("Project metadata is missing")?;
        let mut mapped = std::collections::BTreeMap::new();
        if let Some(steps) = session["steps"].as_array() {
            for step in steps {
                for (key, frame_id, _) in step_frame_assets(step) {
                    if let Some(url) = frame_id.as_ref().and_then(|id| out.get(id)) { mapped.insert(key, url.clone()); }
                }
            }
        }
        Ok(mapped)
    }

    /// Reads raw binary image bytes and MIME type for a specific `(session_id, step_id)` frame.
    pub fn get_frame_raw_bytes(
        &self,
        session_id: &str,
        step_id: &str,
    ) -> Result<Option<(String, Vec<u8>)>, String> {
        let clean_sid = sanitize_id_segment(session_id)?;
        let mut clean_step = sanitize_id_segment(step_id)?;
        if let Some(session) = self.get_session(&clean_sid)? {
            if let Some(step) = session["steps"].as_array().and_then(|steps| steps.iter().find(|step| step["id"].as_str() == Some(step_id))) {
                if step["captureStatus"].as_str() == Some("missing") && step["frameId"].is_null() { return Ok(None); }
                if let Some(frame_id) = step["frameId"].as_str() { clean_step = sanitize_id_segment(frame_id)?; }
            }
        }
        let Some(project_dir) = self.find_project_dir_by_session_id(&clean_sid)? else {
            return Ok(None);
        };
        let frames_dir = project_dir.join("frames");
        if !frames_dir.is_dir() {
            return Ok(None);
        }
        for (ext, mime) in IMAGE_EXTENSIONS {
            let candidate = frames_dir.join(format!("{clean_step}.{ext}"));
            if candidate.is_file() {
                let bytes =
                    fs::read(&candidate).map_err(|e| format!("Failed to read frame bytes: {e}"))?;
                return Ok(Some(((*mime).to_string(), bytes)));
            }
        }
        Ok(None)
    }

    pub fn get_frame(&self, frame_id: &str) -> Result<Option<FrameRecord>, String> {
        let clean_id = sanitize_id_segment(frame_id)?;
        let ws = self.workspace_path();
        if !ws.is_dir() {
            return Ok(None);
        }
        let entries = fs::read_dir(&ws).map_err(|e| format!("Failed to scan workspace: {e}"))?;
        for entry in entries.flatten() {
            let project_dir = entry.path();
            if !project_dir.is_dir() {
                continue;
            }
            let frames_dir = project_dir.join("frames");
            if !frames_dir.is_dir() {
                continue;
            }
            for (ext, mime) in IMAGE_EXTENSIONS {
                let candidate = frames_dir.join(format!("{clean_id}.{ext}"));
                if !candidate.is_file() {
                    continue;
                }
                let bytes =
                    fs::read(&candidate).map_err(|e| format!("Failed to read frame: {e}"))?;
                let session_id = fs::read_to_string(project_dir.join("session.json"))
                    .ok()
                    .and_then(|raw| serde_json::from_str::<Map<String, Value>>(&raw).ok())
                    .and_then(|m| m.get("id").and_then(Value::as_str).map(str::to_string))
                    .unwrap_or_default();
                return Ok(Some(FrameRecord {
                    id: clean_id.clone(),
                    session_id,
                    step_id: clean_id,
                    mime: (*mime).to_string(),
                    data_url: format!("data:{mime};base64,{}", BASE64.encode(bytes)),
                }));
            }
        }
        Ok(None)
    }

    pub fn delete_frame(
        &self,
        frame_id: &str,
        session_id: Option<&str>,
        step_id: Option<&str>,
    ) -> Result<bool, String> {
        let target_stem = sanitize_id_segment(step_id.unwrap_or(frame_id))?;
        let clean_frame = sanitize_id_segment(frame_id)?;

        if let Some(sid) = session_id {
            if let Some(project_dir) = self.find_project_dir_by_session_id(sid)? {
                let frames_dir = project_dir.join("frames");
                let mut deleted = false;
                for stem in [&target_stem, &clean_frame] {
                    for (ext, _) in IMAGE_EXTENSIONS {
                        let candidate = frames_dir.join(format!("{stem}.{ext}"));
                        if candidate.is_file() {
                            fs::remove_file(candidate)
                                .map_err(|e| format!("Failed to remove frame: {e}"))?;
                            deleted = true;
                        }
                    }
                }
                return Ok(deleted);
            }
        }

        let ws = self.workspace_path();
        if !ws.is_dir() {
            return Ok(false);
        }
        let mut deleted = false;
        if let Ok(entries) = fs::read_dir(&ws) {
            for entry in entries.flatten() {
                let frames_dir = entry.path().join("frames");
                if !frames_dir.is_dir() {
                    continue;
                }
                for (ext, _) in IMAGE_EXTENSIONS {
                    let candidate = frames_dir.join(format!("{clean_frame}.{ext}"));
                    if candidate.is_file() {
                        fs::remove_file(candidate)
                            .map_err(|e| format!("Failed to remove frame: {e}"))?;
                        deleted = true;
                    }
                }
            }
        }
        Ok(deleted)
    }

    pub fn delete_session_frames(&self, session_id: &str) -> Result<bool, String> {
        let Some(project_dir) = self.find_project_dir_by_session_id(session_id)? else {
            return Ok(false);
        };
        let frames_dir = project_dir.join("frames");
        if frames_dir.is_dir() {
            fs::remove_dir_all(&frames_dir)
                .map_err(|e| format!("Failed to remove frames directory: {e}"))?;
            fs::create_dir_all(&frames_dir)
                .map_err(|e| format!("Failed to recreate frames directory: {e}"))?;
        }
        Ok(true)
    }

    /// Preserve active projects, checkpoints, the last metadata backup and pending captures.
    pub fn cleanup_orphans(&self) -> Result<Value, String> {
        let mut removed = 0u64;
        let mut bytes = 0u64;
        for entry in fs::read_dir(self.workspace_path()).map_err(|e| e.to_string())?.flatten() {
            let dir = entry.path();
            if !dir.is_dir() || !dir.join("session.json").is_file() { continue; }
            let mut used = std::collections::HashSet::<String>::new();
            let mut valid = true;
            for name in ["session.json", "session.previous.json", ".capture-pending.json"] {
                let file = dir.join(name);
                if !file.exists() { continue; }
                let parsed = fs::read(file).ok().and_then(|raw| serde_json::from_slice::<Value>(&raw).ok());
                let Some(value) = parsed else { valid = false; break };
                let session = if name == ".capture-pending.json" { &value["session"] } else { &value };
                let Some(steps) = session["steps"].as_array() else { valid = false; break };
                for step in steps {
                    used.extend(step_frame_assets(step).into_iter().filter_map(|(_, id, _)| id));
                }
            }
            if !valid { continue; }
            let Ok(frames) = fs::read_dir(dir.join("frames")) else { continue };
            for frame in frames.flatten() {
                let path = frame.path();
                if !path.is_file() || mime_for_path(&path).is_none() { continue; }
                let Some(stem) = path.file_stem().and_then(|stem| stem.to_str()) else { continue };
                if used.contains(stem) { continue; }
                let size = fs::metadata(&path).map_err(|e| e.to_string())?.len();
                fs::remove_file(&path).map_err(|e| e.to_string())?;
                removed += 1;
                bytes += size;
            }
        }
        Ok(json!({ "removed": removed, "bytes": bytes }))
    }

    pub fn storage_usage(&self) -> Result<StorageUsage, String> {
        let ws = self.workspace_path();
        let mut sessions = 0usize;
        let mut frames = 0usize;
        let mut bytes = 0u64;

        if ws.is_dir() {
            for entry in fs::read_dir(&ws).map_err(|e| format!("Failed to scan workspace: {e}"))? {
                let Ok(entry) = entry else { continue };
                let folder = entry.path();
                if !folder.is_dir() {
                    continue;
                }
                if folder.join("session.json").is_file() {
                    sessions += 1;
                }
                let frames_dir = folder.join("frames");
                if !frames_dir.is_dir() {
                    continue;
                }
                if let Ok(frame_entries) = fs::read_dir(&frames_dir) {
                    for f in frame_entries.flatten() {
                        let fp = f.path();
                        if fp.is_file() && mime_for_path(&fp).is_some() {
                            frames += 1;
                            if let Ok(meta) = f.metadata() {
                                bytes += meta.len();
                            }
                        }
                    }
                }
            }
        }

        Ok(StorageUsage {
            sessions,
            frames,
            bytes,
            workspace_dir: self.config.workspace_dir.clone(),
        })
    }

    pub fn clear_all(&self) -> Result<(), String> {
        let ws = self.workspace_path();
        if !ws.is_dir() {
            return Ok(());
        }
        for entry in fs::read_dir(&ws).map_err(|e| format!("Failed to scan workspace: {e}"))? {
            let Ok(entry) = entry else { continue };
            let path = entry.path();
            if path.is_dir() && (path.join("session.json").is_file() || path.join("frames").is_dir())
            {
                fs::remove_dir_all(&path)
                    .map_err(|e| format!("Failed to clear project folder: {e}"))?;
            }
        }
        Ok(())
    }
}

fn merge_finished_ocr(session: &mut Value, current: &Value) {
    let Some(steps) = session.get_mut("steps").and_then(Value::as_array_mut) else { return };
    let Some(saved_steps) = current.get("steps").and_then(Value::as_array) else { return };
    for step in steps {
        if step.get("ocrStatus").and_then(Value::as_str) != Some("pending") {
            continue;
        }
        let Some(saved) = saved_steps.iter().find(|saved| saved.get("id") == step.get("id")) else {
            continue;
        };
        if !matches!(saved.get("ocrStatus").and_then(Value::as_str), Some("done" | "failed")) {
            continue;
        }
        step["ocrStatus"] = saved["ocrStatus"].clone();
        for (field, baked_only) in [("regions", true), ("piiTypes", false)] {
            if let (Some(local), Some(remote)) = (
                step.get_mut(field).and_then(Value::as_array_mut),
                saved.get(field).and_then(Value::as_array),
            ) {
                for value in remote {
                    if (!baked_only || value.get("baked").and_then(Value::as_bool) == Some(true))
                        && !local.contains(value)
                    {
                        local.push(value.clone());
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_root(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("clickdemo-ws-test-{tag}-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn input_variants_survive_import_replacement_restart_and_cleanup() {
        let root = make_temp_root("input_variants");
        let config = root.join("config.json");
        let workspace = root.join("projects");
        let store = WorkspaceStore::new_with_paths(config.clone(), workspace.clone()).unwrap();
        let step = json!({ "id": "input", "frameId": "browser_before", "afterFrameId": "browser_after",
            "captureStatus": "ready", "input": { "typedText": "hello", "microFrames": [{ "frameId": "browser_micro", "timeMs": 100 }] } });
        let session = json!({ "id": "import", "projectId": "project", "revisionId": "one", "updatedAt": 1,
            "schemaVersion": 4, "steps": [step], "tracks": { "visual": [{ "id": "input", "type": "capture-step" }] } });
        let frames = HashMap::from([("input".into(), TINY_PNG_DATA_URL.into()),
            ("input:after".into(), "data:image/webp;base64,UklGRg==".into()),
            ("input:micro:0".into(), TINY_PNG_DATA_URL.into())]);
        let imported = store.commit_project(None, vec![ProjectEntry { session, frames: frames.clone(), replace_frames: true }]).unwrap();
        assert_eq!(store.get_session_frames("import").unwrap(), frames);
        assert_eq!(imported["tracks"]["visual"][0]["afterFrameId"], imported["steps"][0]["afterFrameId"]);
        assert_eq!(store.get_session_frame_urls("import").unwrap().len(), 3);
        assert!(!imported["steps"][0]["afterFrameId"].as_str().unwrap().contains(':'));
        let restarted = WorkspaceStore::new_with_paths(config, workspace).unwrap();
        restarted.cleanup_orphans().unwrap();
        assert_eq!(restarted.get_session_frames("import").unwrap(), frames);
        let mut next = imported.clone(); next["revisionId"] = json!("two"); next["updatedAt"] = json!(2);
        let mut missing = frames.clone(); missing.remove("input:after");
        assert!(restarted.commit_project(Some(ProjectGuard { id: "import".into(), base: json!({ "revisionId": "one" }) }),
            vec![ProjectEntry { session: next.clone(), frames: missing, replace_frames: true }]).is_err());
        assert_eq!(restarted.get_session("import").unwrap().unwrap(), imported);
        assert_eq!(restarted.get_session_frames("import").unwrap(), frames);
        restarted.commit_project(Some(ProjectGuard { id: "import".into(), base: json!({ "revisionId": "one" }) }),
            vec![ProjectEntry { session: next, frames: frames.clone(), replace_frames: true }]).unwrap();
        restarted.cleanup_orphans().unwrap();
        assert_eq!(restarted.get_session_frames("import").unwrap(), frames);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn replacing_a_frame_preserves_old_pixels_and_resolves_new_metadata_after_restart() {
        let root = make_temp_root("frame_replace");
        let config = root.join("config.json");
        let workspace = root.join("projects");
        let store = WorkspaceStore::new_with_paths(config.clone(), workspace.clone()).unwrap();
        let original = json!({ "id": "replace", "revisionId": "first", "updatedAt": 1, "steps": [{ "id": "step", "frameId": "step", "captureStatus": "ready", "label": "Keep this" }] });
        store.save_session(original.clone()).unwrap();
        store.save_frame("replace", "step", TINY_PNG_DATA_URL, None).unwrap();
        let replacement = "data:image/webp;base64,UklGRg==";
        let next = json!({ "id": "replace", "revisionId": "second", "updatedAt": 2, "steps": [{ "id": "step", "label": "Keep this", "captureStatus": "ready" }] });
        let saved = store.commit_project(Some(ProjectGuard { id: "replace".into(), base: json!({ "revisionId": "first", "updatedAt": 1, "exact": true }) }), vec![ProjectEntry {
            session: next, frames: HashMap::from([("step".into(), replacement.into())]), replace_frames: false,
        }]).unwrap();
        assert_eq!(saved["steps"][0]["id"], "step");
        assert_ne!(saved["steps"][0]["frameId"], "step");
        assert_eq!(store.get_session_frames("replace").unwrap()["step"], replacement);
        let dir = store.find_project_dir_by_session_id("replace").unwrap().unwrap();
        assert!(dir.join("frames/step.png").is_file());
        let reopened = WorkspaceStore::new_with_paths(config, workspace).unwrap();
        assert_eq!(reopened.get_session_frames("replace").unwrap()["step"], replacement);
        assert!(reopened.get_session_frame_urls("replace").unwrap()["step"].contains("/frame_"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn stale_studio_save_keeps_completed_ocr_and_user_edits() {
        let root = make_temp_root("ocr_merge");
        let store = WorkspaceStore::new_with_paths(root.join("config.json"), root.join("projects")).unwrap();
        let baked = json!({ "x": 0.1, "baked": true });
        let manual = json!({ "x": 0.2, "baked": false });
        store.save_session(json!({
            "id": "session_ocr",
            "steps": [
                { "id": "step_1", "ocrStatus": "done", "regions": [baked], "piiTypes": ["email"] },
                { "id": "step_2", "ocrStatus": "failed", "regions": [], "piiTypes": [] },
            ]
        })).unwrap();
        let updated = store.save_studio_session(json!({
            "id": "session_ocr",
            "steps": [
                { "id": "step_1", "ocrStatus": "pending", "regions": [manual], "piiTypes": [], "note": "Edited" },
                { "id": "step_2", "ocrStatus": "pending", "regions": [], "piiTypes": [] },
            ]
        })).unwrap();
        assert_eq!(updated["steps"][0]["ocrStatus"], "done");
        assert_eq!(updated["steps"][0]["note"], "Edited");
        assert_eq!(updated["steps"][0]["regions"], json!([manual, baked]));
        assert_eq!(updated["steps"][0]["piiTypes"], json!(["email"]));
        assert_eq!(updated["steps"][1]["ocrStatus"], "failed");
        let _ = fs::remove_dir_all(root);
    }

    const TINY_PNG_DATA_URL: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

    #[test]
    fn archived_projects_survive_restart_with_images_and_history() {
        let root = make_temp_root("archive_library");
        let store = WorkspaceStore::new_with_paths(root.join("config.json"), root.join("projects")).unwrap();
        store.save_session(json!({ "id": "archived", "archivedAt": 100, "updatedAt": 100,
            "steps": [{ "id": "image", "frameId": "image" }] })).unwrap();
        store.save_frame("archived", "image", TINY_PNG_DATA_URL, None).unwrap();
        store.save_session(json!({ "id": "checkpoint", "historyOf": "archived", "steps": [{ "id": "history", "frameId": "history" }] })).unwrap();
        store.save_frame("checkpoint", "history", TINY_PNG_DATA_URL, None).unwrap();
        let restarted = WorkspaceStore::new_with_paths(root.join("config.json"), root.join("projects")).unwrap();
        assert_eq!(restarted.list_sessions().unwrap()[0]["archivedAt"], 100);
        assert_eq!(restarted.cleanup_orphans().unwrap()["removed"], 0);
        assert_eq!(restarted.get_session_frames("archived").unwrap()["image"], TINY_PNG_DATA_URL);
        assert_eq!(restarted.get_session_frames("checkpoint").unwrap()["history"], TINY_PNG_DATA_URL);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn failed_capture_keeps_metadata_unchanged_and_replays_after_restart() {
        let root = make_temp_root("capture_recovery");
        let store = WorkspaceStore::new_with_paths(root.join("config.json"), root.join("projects")).unwrap();
        let base = json!({ "id": "capture", "updatedAt": 1, "recordingState": "recording", "steps": [] });
        store.save_session(base.clone()).unwrap();
        let dir = store.find_project_dir_by_session_id("capture").unwrap().unwrap();
        fs::rename(dir.join("frames"), dir.join("frames-held")).unwrap();
        fs::write(dir.join("frames"), b"blocked").unwrap();
        let step = json!({ "id": "click", "ocrStatus": "pending" });
        assert!(store.save_capture_step("capture", step, TINY_PNG_DATA_URL, 1, 1).is_err());
        assert_eq!(store.get_session("capture").unwrap().unwrap(), base);
        assert!(dir.join(".capture-pending.json").is_file());
        fs::remove_file(dir.join("frames")).unwrap();
        fs::rename(dir.join("frames-held"), dir.join("frames")).unwrap();
        let restarted = WorkspaceStore::new_with_paths(root.join("config.json"), root.join("projects")).unwrap();
        let saved = restarted.get_session("capture").unwrap().unwrap();
        assert_eq!(saved["steps"].as_array().unwrap().len(), 1);
        assert_eq!(saved["recordingState"], "interrupted");
        assert_eq!(restarted.get_session_frames("capture").unwrap()["click"], TINY_PNG_DATA_URL);
        assert!(!dir.join(".capture-pending.json").exists());
        assert_eq!(restarted.recovery_report().recovered_projects, vec!["capture"]);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn recovery_retains_committed_ocr_pixels_and_restores_corrupt_metadata_backup() {
        let root = make_temp_root("backup_recovery");
        let store = WorkspaceStore::new_with_paths(root.join("config.json"), root.join("projects")).unwrap();
        store.save_session(json!({ "id": "safe", "updatedAt": 1, "steps": [] })).unwrap();
        store.save_capture_step("safe", json!({ "id": "click", "ocrStatus": "done" }), TINY_PNG_DATA_URL, 1, 1).unwrap();
        let dir = store.find_project_dir_by_session_id("safe").unwrap().unwrap();
        let safe_pixels = format!("data:image/png;base64,{}", BASE64.encode(b"redacted pixels"));
        store.save_frame("safe", "click", &safe_pixels, None).unwrap();
        let current = store.get_session("safe").unwrap().unwrap();
        atomic_write(&dir.join(".capture-pending.json"), &serde_json::to_vec(&json!({
            "session": current, "stepId": "click", "dataUrl": TINY_PNG_DATA_URL, "baseUpdatedAt": 1
        })).unwrap()).unwrap();
        let restarted = WorkspaceStore::new_with_paths(root.join("config.json"), root.join("projects")).unwrap();
        assert_eq!(restarted.get_session_frames("safe").unwrap()["click"], safe_pixels);
        let current = restarted.get_session("safe").unwrap().unwrap();
        restarted.save_session(current.clone()).unwrap();
        fs::write(dir.join("session.json"), b"{broken").unwrap();
        let recovered = WorkspaceStore::new_with_paths(root.join("config.json"), root.join("projects")).unwrap();
        assert_eq!(recovered.get_session("safe").unwrap().unwrap(), current);
        assert!(recovered.recovery_report().recovered_projects.contains(&"safe".into()));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn cleanup_preserves_project_backup_images_and_removes_only_orphans() {
        let root = make_temp_root("cleanup");
        let store = WorkspaceStore::new_with_paths(root.join("config.json"), root.join("projects")).unwrap();
        store.save_session(json!({ "id": "cleanup", "steps": [{ "id": "old", "frameId": "old" }] })).unwrap();
        for id in ["old", "current", "orphan"] { store.save_frame("cleanup", id, TINY_PNG_DATA_URL, None).unwrap(); }
        store.save_session(json!({ "id": "cleanup", "steps": [{ "id": "current", "frameId": "current" }] })).unwrap();
        let result = store.cleanup_orphans().unwrap();
        assert_eq!(result["removed"], 1);
        let frames = store.get_session_frames("cleanup").unwrap();
        assert!(frames.contains_key("current") && !frames.contains_key("orphan"));
        assert!(store.get_frame("old").unwrap().is_some(), "metadata backup pixels must remain on disk");
        assert!(store.get_frame("orphan").unwrap().is_none());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn project_commit_rolls_back_staged_frames_and_keeps_a_checkpoint_on_update() {
        let root = make_temp_root("project_versions");
        let store = WorkspaceStore::new_with_paths(root.join("config.json"), root.join("projects")).unwrap();
        let active = json!({
            "id": "active", "projectId": "project", "revisionId": "first", "updatedAt": 1,
            "steps": [{ "id": "old", "frameId": "old" }]
        });
        store.save_session(active.clone()).unwrap();
        store.save_frame("active", "old", TINY_PNG_DATA_URL, None).unwrap();
        let guard = || ProjectGuard { id: "active".into(), base: json!({ "revisionId": "first", "updatedAt": 1, "exact": true }) };
        let checkpoint = || ProjectEntry {
            session: json!({
                "id": "history", "projectId": "project", "historyOf": "active", "revisionId": "first",
                "steps": [{ "id": "old_copy" }]
            }),
            frames: HashMap::from([("old_copy".into(), TINY_PNG_DATA_URL.into())]),
            replace_frames: false,
        };
        let invalid = ProjectEntry {
            session: json!({ "id": "active", "revisionId": "second", "steps": [{ "id": "new" }, { "id": "invalid" }] }),
            frames: HashMap::from([("new".into(), TINY_PNG_DATA_URL.into()), ("invalid".into(), "not an image".into())]),
            replace_frames: true,
        };
        assert!(store.commit_project(Some(guard()), vec![checkpoint(), invalid]).is_err());
        assert_eq!(store.get_session("active").unwrap().unwrap(), active);
        assert!(store.list_project_versions("active").unwrap().is_empty());
        assert!(!store.get_session_frames("active").unwrap().contains_key("new"));

        let valid = ProjectEntry {
            session: json!({ "id": "active", "revisionId": "second", "steps": [{ "id": "new" }] }),
            frames: HashMap::from([("new".into(), TINY_PNG_DATA_URL.into())]),
            replace_frames: true,
        };
        assert_eq!(store.commit_project(Some(guard()), vec![checkpoint(), valid]).unwrap()["revisionId"], "second");
        assert_eq!(store.get_session_frames("active").unwrap().len(), 1);
        assert_eq!(store.list_sessions().unwrap().len(), 1);
        assert_eq!(store.get_session_frames("history").unwrap()["old_copy"], TINY_PNG_DATA_URL);
        assert!(store.commit_project(Some(guard()), vec![checkpoint()]).is_err());
        assert!(store.delete_session("active").unwrap());
        assert!(store.get_session("history").unwrap().is_none());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn session_crud_reuses_folder_when_renamed() {
        let root = make_temp_root("crud");
        let store =
            WorkspaceStore::new_with_paths(root.join("app-config.json"), root.join("ClickDemo"))
                .unwrap();

        let saved = store
            .save_session(json!({
                "id": "session_abc12345",
                "title": "VS Code Debug Guide",
                "updatedAt": 1000,
                "steps": [{ "id": "step_1", "label": "Open Run panel", "regions": [] }]
            }))
            .unwrap();
        assert_eq!(saved["id"], "session_abc12345");

        let listed = store.list_sessions().unwrap();
        assert_eq!(listed.len(), 1);
        let original_folder = listed[0]["folderPath"].as_str().unwrap().to_string();

        // Renaming title must reuse the existing directory instead of duplicating it.
        store
            .save_session(json!({
                "id": "session_abc12345",
                "title": "VS Code 调试教程",
                "updatedAt": 2000,
                "steps": [{ "id": "step_1", "label": "Open Run panel", "regions": [{ "x": 0.1 }] }]
            }))
            .unwrap();

        let listed_after = store.list_sessions().unwrap();
        assert_eq!(listed_after.len(), 1);
        assert_eq!(listed_after[0]["folderPath"].as_str().unwrap(), original_folder);
        assert_eq!(listed_after[0]["regionCount"], 1);

        let loaded = store.get_session("session_abc12345").unwrap().unwrap();
        assert_eq!(loaded["title"], "VS Code 调试教程");

        assert_eq!(store.delete_session("session_abc12345").unwrap(), true);
        assert_eq!(store.list_sessions().unwrap().len(), 0);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn frames_store_binary_and_keep_session_json_free_of_base64() {
        let root = make_temp_root("frames");
        let store =
            WorkspaceStore::new_with_paths(root.join("app-config.json"), root.join("ClickDemo"))
                .unwrap();

        store
            .save_session(json!({
                "id": "session_frame_01",
                "title": "Frame Test",
                "updatedAt": 100,
                "frames": { "step_1": TINY_PNG_DATA_URL },
                "steps": [{ "id": "step_1", "label": "Step 1" }]
            }))
            .unwrap();

        let frame_id = store
            .save_frame("session_frame_01", "step_1", TINY_PNG_DATA_URL, None)
            .unwrap();
        assert_eq!(frame_id, "step_1");

        let project_folder = PathBuf::from(
            store.list_sessions().unwrap()[0]["folderPath"]
                .as_str()
                .unwrap(),
        );
        let session_text = fs::read_to_string(project_folder.join("session.json")).unwrap();
        assert!(!session_text.contains("data:image"));
        assert!(project_folder.join("frames").join("step_1.png").is_file());

        let frames = store.get_session_frames("session_frame_01").unwrap();
        assert_eq!(frames.get("step_1").unwrap(), TINY_PNG_DATA_URL);

        let single = store.get_frame("step_1").unwrap().unwrap();
        assert_eq!(single.session_id, "session_frame_01");
        assert_eq!(single.data_url, TINY_PNG_DATA_URL);

        let usage = store.storage_usage().unwrap();
        assert_eq!(usage.sessions, 1);
        assert_eq!(usage.frames, 1);
        assert!(usage.bytes > 0);

        assert_eq!(
            store
                .delete_frame("step_1", Some("session_frame_01"), Some("step_1"))
                .unwrap(),
            true
        );
        assert_eq!(store.get_session_frames("session_frame_01").unwrap().len(), 0);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn rejects_path_traversal_identifiers() {
        assert!(sanitize_id_segment("../escape").is_err());
        assert!(sanitize_id_segment("a/b").is_err());
        assert!(sanitize_id_segment("a\\b").is_err());
        assert!(sanitize_id_segment("..").is_err());
        assert!(sanitize_id_segment("").is_err());
        assert!(sanitize_id_segment("step_1234").is_ok());

        let root = make_temp_root("traversal");
        let store =
            WorkspaceStore::new_with_paths(root.join("app-config.json"), root.join("ClickDemo"))
                .unwrap();
        assert!(store
            .save_frame("../escape", "step_1", TINY_PNG_DATA_URL, None)
            .is_err());
        assert!(store
            .save_frame("session_ok", "..\\evil", TINY_PNG_DATA_URL, None)
            .is_err());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn settings_merge_and_custom_workspace_switch_work() {
        let root = make_temp_root("settings");
        let ws_a = root.join("WorkspaceA");
        let ws_b = root.join("WorkspaceB");
        let mut store =
            WorkspaceStore::new_with_paths(root.join("app-config.json"), ws_a.clone()).unwrap();

        let patched = store.set_settings(json!({ "lang": "zh", "autoRedact": false })).unwrap();
        assert_eq!(patched["lang"], "zh");
        assert_eq!(patched["autoRedact"], false);
        assert_eq!(patched["captureFrames"], true);

        store
            .save_session(json!({
                "id": "session_in_a",
                "title": "In A",
                "updatedAt": 1,
                "steps": []
            }))
            .unwrap();
        assert_eq!(store.list_sessions().unwrap().len(), 1);

        let updated_cfg = store
            .update_config(DesktopConfigPatch {
                workspace_dir: Some(ws_b.to_string_lossy().into_owned()),
                close_to_tray: Some(false),
                record_shortcut: Some("Ctrl+Shift+9".to_string()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(updated_cfg.close_to_tray, false);
        assert_eq!(updated_cfg.record_shortcut, "Ctrl+Shift+9");
        assert_eq!(store.list_sessions().unwrap().len(), 0);
        assert!(ws_b.is_dir());

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn exposes_custom_protocol_frame_urls_and_raw_bytes_without_base64_ipc() {
        let root = make_temp_root("proto");
        let ws = root.join("ClickVideo");
        let store = WorkspaceStore::new_with_paths(root.join("cfg.json"), ws).unwrap();

        let tiny_png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
        store
            .save_session(json!({
                "id": "sess_proto",
                "title": "Proto Test",
                "updatedAt": 1,
                "steps": [{ "id": "step_1", "label": "Click" }]
            }))
            .unwrap();
        store
            .save_frame("sess_proto", "step_1", tiny_png, None)
            .unwrap();

        let urls = store.get_session_frame_urls("sess_proto").unwrap();
        let url = urls.get("step_1").unwrap();
        assert!(url.starts_with("http://clickvideo.localhost/frame/sess_proto/step_1?v="));

        let (mime, raw) = store
            .get_frame_raw_bytes("sess_proto", "step_1")
            .unwrap()
            .unwrap();
        assert_eq!(mime, "image/png");
        assert_eq!(&raw[0..4], &[0x89, b'P', b'N', b'G']);

        let _ = fs::remove_dir_all(root);
    }
}
