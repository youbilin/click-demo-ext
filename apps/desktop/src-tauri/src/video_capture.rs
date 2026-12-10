use crate::capture::{
    capture_window_or_rect_rgba_scaled, PhysicalRect, DEFAULT_MAX_CAPTURE_WIDTH,
};
use crate::input_hook::{now_millis, MouseButtonKind, RawInputEvent};
use crate::session::CaptureTarget;
use crate::workspace::slugify_folder_name;
use crossbeam_channel::Receiver;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub const DEFAULT_VIDEO_FPS: u32 = 20;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipEventRecord {
    pub t_ms: u64,
    pub kind: String,
    pub nx: f64,
    pub ny: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keystroke: Option<String>,
}

#[derive(Debug, Clone)]
pub struct VideoClipFinish {
    pub project_id: String,
    pub project_dir: PathBuf,
    pub clip_src: String,
    pub events_src: String,
    pub duration_ms: u64,
    pub width: u32,
    pub height: u32,
    pub frame_count: usize,
}

pub enum VideoWorkerMsg {
    Input(RawInputEvent),
    Stop,
}

/// Ensures dimensions are non-zero even numbers required by H.264 `yuv420p`.
pub fn even_video_dimensions(width: u32, height: u32, max_width: u32) -> (u32, u32) {
    let (mut w, mut h) = crate::capture::fit_capture_dimensions(width, height, max_width);
    if w % 2 == 1 {
        w = w.saturating_sub(1).max(2);
    }
    if h % 2 == 1 {
        h = h.saturating_sub(1).max(2);
    }
    (w.max(2), h.max(2))
}

/// Resolves a local `ffmpeg` executable from env override, executable sibling, or PATH.
pub fn resolve_ffmpeg_binary() -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("CLICKVIDEO_FFMPEG_PATH") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for rel in ["ffmpeg.exe", "bin/ffmpeg.exe", "resources/ffmpeg.exe", "ffmpeg"] {
                let candidate = dir.join(rel);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    let probe = if cfg!(target_os = "windows") { "ffmpeg.exe" } else { "ffmpeg" };
    let mut cmd = Command::new(probe);
    cmd.arg("-version")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    if cmd.status().map(|s| s.success()).unwrap_or(false) {
        return Some(PathBuf::from(probe));
    }
    None
}

/// Builds a canonical Schema v4 `project.json` containing one continuous `video-clip` scene.
pub fn build_video_clip_project(
    project_id: &str,
    title: &str,
    clip_src: &str,
    events_src: &str,
    width: u32,
    height: u32,
    fps: u32,
    duration_ms: u64,
    now_ms: u64,
) -> Value {
    let safe_duration = duration_ms.max(400);
    let safe_fps = match fps {
        24 | 25 | 30 | 50 | 60 => fps,
        _ => 30,
    };
    json!({
        "id": project_id,
        "projectId": project_id,
        "schema": 4,
        "schemaVersion": 4,
        "revision": 1,
        "updatedBy": "desktop-recorder",
        "title": title,
        "description": "",
        "siteUrl": "",
        "motion": "smooth",
        "stageStyle": "framed",
        "director": Value::Null,
        "recordingState": "complete",
        "createdAt": now_ms,
        "updatedAt": now_ms,
        "viewport": {
            "width": width,
            "height": height,
        },
        "canvas": {
            "aspectRatio": "16:9",
            "width": 1920,
            "height": 1080,
            "fps": safe_fps,
            "theme": "obsidian-glass",
        },
        "script": {
            "pacingMode": "audio-driven",
            "gapBetweenBlocksMs": 220,
            "blocks": [],
        },
        "steps": [],
        "tracks": {
            "visual": [{
                "id": "clip_01",
                "type": "video-clip",
                "title": title,
                "src": clip_src,
                "eventsSrc": events_src,
                "startMs": 0,
                "durationMs": safe_duration,
                "holdMs": 0,
                "trimStartMs": 0,
                "trimEndMs": safe_duration,
                "playbackRate": 1,
                "viewport": {
                    "width": width,
                    "height": height,
                },
            }],
            "camera": [],
            "webcam": [],
            "captions": [],
            "audio": {
                "voiceovers": [],
                "bgm": [],
                "sfx": [],
            },
        },
        "compat": {
            "v3StepsAvailable": true,
        },
    })
}

fn ensure_v4_project_dirs(project_dir: &Path) -> Result<(), String> {
    for sub in [
        "frames",
        "clips",
        "camera",
        "audio/voice",
        "audio/bgm",
        "audio/sfx",
        "scenes",
        "covers/renders",
        "history",
        "exports",
    ] {
        fs::create_dir_all(project_dir.join(sub))
            .map_err(|e| format!("Failed to create project subdir {sub}: {e}"))?;
    }
    Ok(())
}

fn crop_or_pad_rgba_to_even(
    rgba: &[u8],
    src_w: u32,
    src_h: u32,
    dst_w: u32,
    dst_h: u32,
) -> Vec<u8> {
    if src_w == dst_w && src_h == dst_h && rgba.len() == (dst_w as usize) * (dst_h as usize) * 4 {
        return rgba.to_vec();
    }
    let mut out = vec![0u8; (dst_w as usize) * (dst_h as usize) * 4];
    let copy_w = src_w.min(dst_w) as usize;
    let copy_h = src_h.min(dst_h) as usize;
    for y in 0..copy_h {
        let src_start = y * (src_w as usize) * 4;
        let dst_start = y * (dst_w as usize) * 4;
        let row_bytes = copy_w * 4;
        if src_start + row_bytes <= rgba.len() && dst_start + row_bytes <= out.len() {
            out[dst_start..dst_start + row_bytes]
                .copy_from_slice(&rgba[src_start..src_start + row_bytes]);
        }
    }
    out
}

pub fn create_video_project_dir(
    workspace_dir: &Path,
    project_id: &str,
    title: &str,
) -> Result<PathBuf, String> {
    fs::create_dir_all(workspace_dir)
        .map_err(|e| format!("Failed to create workspace dir: {e}"))?;
    let base = slugify_folder_name(title, project_id);
    let mut candidate = workspace_dir.join(&base);
    let mut suffix = 2usize;
    while candidate.exists() {
        candidate = workspace_dir.join(format!("{base}_{suffix}"));
        suffix += 1;
    }
    ensure_v4_project_dirs(&candidate)?;
    Ok(candidate)
}

/// Runs a continuous screen recording loop piping captured RGBA frames into local `ffmpeg`
/// and writing a Schema v4 `project.json` + `clips/clip_01.mp4` + `clips/clip_01.events.json`.
pub fn run_continuous_video_worker<F>(
    ffmpeg_bin: PathBuf,
    workspace_dir: PathBuf,
    project_id: String,
    title: String,
    target: CaptureTarget,
    paused: Arc<AtomicBool>,
    seconds_atomic: Arc<AtomicUsize>,
    rx: Receiver<VideoWorkerMsg>,
    mut on_tick: F,
) -> Result<Option<VideoClipFinish>, String>
where
    F: FnMut(usize),
{
    let initial_rect = target.initial_rect();
    if !initial_rect.is_valid() {
        return Err("Selected capture target has invalid dimensions.".to_string());
    }
    let (out_w, out_h) = even_video_dimensions(
        initial_rect.width as u32,
        initial_rect.height as u32,
        DEFAULT_MAX_CAPTURE_WIDTH,
    );
    let project_dir = create_video_project_dir(&workspace_dir, &project_id, &title)?;
    let clip_src = "clips/clip_01.mp4".to_string();
    let events_src = "clips/clip_01.events.json".to_string();
    let clip_path = project_dir.join(&clip_src);

    let size_arg = format!("{out_w}x{out_h}");
    let fps_arg = DEFAULT_VIDEO_FPS.to_string();
    let mut cmd = Command::new(&ffmpeg_bin);
    cmd.args([
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgba",
        "-s",
        &size_arg,
        "-r",
        &fps_arg,
        "-i",
        "pipe:0",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-crf",
        "22",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
    ])
    .arg(&clip_path)
    .stdin(Stdio::piped())
    .stdout(Stdio::null())
    .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start ffmpeg video capture: {e}"))?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "Failed to open ffmpeg stdin pipe".to_string())?;

    let frame_interval = Duration::from_millis((1000 / DEFAULT_VIDEO_FPS).max(16) as u64);
    let mut events: Vec<ClipEventRecord> = Vec::new();
    let mut frame_count = 0usize;
    let mut last_reported_sec = 0usize;
    let mut active_elapsed_ms = 0u64;
    let mut last_frame_tick = Instant::now();

    let locked_hwnd = match &target {
        CaptureTarget::Window { hwnd, .. } => Some(*hwnd),
        _ => None,
    };

    let mut stopped = false;
    while !stopped {
        let loop_start = Instant::now();
        while let Ok(msg) = rx.try_recv() {
            match msg {
                VideoWorkerMsg::Stop => {
                    stopped = true;
                    break;
                }
                VideoWorkerMsg::Input(ev) => {
                    if paused.load(Ordering::Relaxed) {
                        continue;
                    }
                    let rect: PhysicalRect = target.live_rect();
                    match ev {
                        RawInputEvent::MouseClick { x, y, button, .. } => {
                            if rect.contains_point(x, y) {
                                let (nx, ny) = rect.normalize_point(x, y);
                                events.push(ClipEventRecord {
                                    t_ms: active_elapsed_ms,
                                    kind: if button == MouseButtonKind::Right {
                                        "right-click".to_string()
                                    } else {
                                        "click".to_string()
                                    },
                                    nx,
                                    ny,
                                    keystroke: None,
                                });
                            }
                        }
                        RawInputEvent::KeyCombo {
                            display,
                            cursor_x,
                            cursor_y,
                            ..
                        } => {
                            let (nx, ny) = if rect.contains_point(cursor_x, cursor_y) {
                                rect.normalize_point(cursor_x, cursor_y)
                            } else {
                                (0.5, 0.5)
                            };
                            events.push(ClipEventRecord {
                                t_ms: active_elapsed_ms,
                                kind: "shortcut".to_string(),
                                nx,
                                ny,
                                keystroke: Some(display),
                            });
                        }
                        _ => {}
                    }
                }
            }
        }
        if stopped {
            break;
        }

        if paused.load(Ordering::Relaxed) {
            last_frame_tick = Instant::now();
            match rx.recv_timeout(Duration::from_millis(60)) {
                Ok(VideoWorkerMsg::Stop) => break,
                Ok(VideoWorkerMsg::Input(_)) | Err(_) => continue,
            }
        }

        let rect = target.live_rect();
        if rect.is_valid() {
            if let Ok((rgba, cap_w, cap_h)) =
                capture_window_or_rect_rgba_scaled(locked_hwnd, rect, out_w, locked_hwnd.is_some())
            {
                let frame_buf = crop_or_pad_rgba_to_even(&rgba, cap_w, cap_h, out_w, out_h);
                if stdin.write_all(&frame_buf).is_err() {
                    break;
                }
                frame_count += 1;
                active_elapsed_ms = (frame_count as u64 * 1000) / DEFAULT_VIDEO_FPS as u64;
                let sec = (active_elapsed_ms / 1000) as usize;
                if sec != last_reported_sec {
                    last_reported_sec = sec;
                    seconds_atomic.store(sec, Ordering::SeqCst);
                    on_tick(sec);
                }
            }
        }

        let spent = loop_start.elapsed();
        let _ = last_frame_tick;
        last_frame_tick = Instant::now();
        if spent < frame_interval {
            match rx.recv_timeout(frame_interval - spent) {
                Ok(VideoWorkerMsg::Stop) => break,
                Ok(VideoWorkerMsg::Input(_)) => {}
                Err(_) => {}
            }
        }
    }

    drop(stdin);
    let output = child
        .wait_with_output()
        .map_err(|e| format!("Failed waiting for ffmpeg: {e}"))?;

    if frame_count == 0 || !output.status.success() || !clip_path.is_file() {
        let _ = fs::remove_dir_all(&project_dir);
        if frame_count == 0 {
            return Ok(None);
        }
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("ffmpeg video capture failed: {}", stderr.trim()));
    }

    let duration_ms = ((frame_count as u64) * 1000 / DEFAULT_VIDEO_FPS as u64).max(400);
    let events_payload = json!({
        "fps": DEFAULT_VIDEO_FPS,
        "width": out_w,
        "height": out_h,
        "durationMs": duration_ms,
        "events": events,
    });
    fs::write(
        project_dir.join(&events_src),
        serde_json::to_vec_pretty(&events_payload).map_err(|e| e.to_string())?,
    )
    .map_err(|e| format!("Failed to write clip events: {e}"))?;

    let project_json = build_video_clip_project(
        &project_id,
        &title,
        &clip_src,
        &events_src,
        out_w,
        out_h,
        DEFAULT_VIDEO_FPS,
        duration_ms,
        now_millis(),
    );
    fs::write(
        project_dir.join("project.json"),
        serde_json::to_vec_pretty(&project_json).map_err(|e| e.to_string())?,
    )
    .map_err(|e| format!("Failed to write video-clip project.json: {e}"))?;

    Ok(Some(VideoClipFinish {
        project_id,
        project_dir,
        clip_src,
        events_src,
        duration_ms,
        width: out_w,
        height: out_h,
        frame_count,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn even_video_dimensions_rounds_odd_sizes_and_caps_width() {
        assert_eq!(even_video_dimensions(1921, 1081, 1920), (1920, 1080));
        assert_eq!(even_video_dimensions(801, 451, 1920), (800, 450));
        assert_eq!(even_video_dimensions(1, 1, 1920), (2, 2));
    }

    #[test]
    fn builds_valid_v4_video_clip_project() {
        let project = build_video_clip_project(
            "proj_clip_1",
            "Continuous Demo",
            "clips/clip_01.mp4",
            "clips/clip_01.events.json",
            1280,
            720,
            20,
            4200,
            1_700_000_000_000,
        );
        assert_eq!(project["schemaVersion"], 4);
        assert_eq!(project["projectId"], "proj_clip_1");
        let scene = &project["tracks"]["visual"][0];
        assert_eq!(scene["type"], "video-clip");
        assert_eq!(scene["src"], "clips/clip_01.mp4");
        assert_eq!(scene["eventsSrc"], "clips/clip_01.events.json");
        assert_eq!(scene["durationMs"], 4200);
        assert_eq!(scene["trimStartMs"], 0);
        assert_eq!(scene["trimEndMs"], 4200);
    }

    #[test]
    fn ffmpeg_encodes_synthetic_rgba_frames_into_playable_mp4() {
        let Some(ffmpeg_bin) = resolve_ffmpeg_binary() else {
            return;
        };
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("clickvideo-vclip-{nanos}"));
        ensure_v4_project_dirs(&dir).unwrap();
        let out_mp4 = dir.join("clips/clip_01.mp4");

        let (w, h) = (160u32, 90u32);
        let mut cmd = Command::new(&ffmpeg_bin);
        cmd.args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgba",
            "-s",
            "160x90",
            "-r",
            "20",
            "-i",
            "pipe:0",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "22",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
        ])
        .arg(&out_mp4)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let mut child = cmd.spawn().expect("spawn ffmpeg");
        {
            let mut stdin = child.stdin.take().unwrap();
            let mut frame = vec![0u8; (w * h * 4) as usize];
            for idx in 0..10u8 {
                for px in frame.chunks_exact_mut(4) {
                    px[0] = 20 + idx * 15;
                    px[1] = 80;
                    px[2] = 200;
                    px[3] = 255;
                }
                stdin.write_all(&frame).unwrap();
            }
        }
        let output = child.wait_with_output().unwrap();
        assert!(
            output.status.success(),
            "ffmpeg failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        let bytes = fs::read(&out_mp4).unwrap();
        assert!(bytes.len() > 256);
        assert!(bytes.windows(4).any(|w| w == b"ftyp"));
        assert!(bytes.windows(4).any(|w| w == b"moov"));
        let _ = fs::remove_dir_all(dir);
    }
}
