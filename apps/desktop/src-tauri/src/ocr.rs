use crate::capture::encode_rgba_for_storage;
use crate::AppState;
use crossbeam_channel::{bounded, Sender};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::OnceLock;
use std::thread;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedactionBox {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub mode: String,
    pub source: String,
    pub baked: bool,
    pub pii_types: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct OcrWordBox {
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone)]
pub struct OcrLineBox {
    pub text: String,
    pub words: Vec<OcrWordBox>,
}

struct PiiRule {
    kind: &'static str,
    re: Regex,
}

fn pii_rules() -> &'static [PiiRule] {
    static RULES: OnceLock<Vec<PiiRule>> = OnceLock::new();
    RULES.get_or_init(|| {
        vec![
            PiiRule {
                kind: "email",
                re: Regex::new(r"(?i)\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b").unwrap(),
            },
            PiiRule {
                kind: "api_key",
                re: Regex::new(
                    r"\b(?:sk(?:[-_](?:live|test|proj|ant))?[-_][A-Za-z0-9_-]{12,}|pk_(?:live|test)_[A-Za-z0-9]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,})\b",
                )
                .unwrap(),
            },
            PiiRule {
                kind: "jwt",
                re: Regex::new(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b")
                    .unwrap(),
            },
            PiiRule {
                kind: "bearer",
                re: Regex::new(r"(?i)\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b").unwrap(),
            },
            PiiRule {
                kind: "card",
                re: Regex::new(r"\b(?:\d[ -]?){13,19}\b").unwrap(),
            },
            PiiRule {
                kind: "phone",
                re: Regex::new(r"\b(?:\+?86[- ]?)?1[3-9]\d{9}\b|\b(?:\+1[- ]?)?\(?\d{3}\)?[-. ]\d{3}[-. ]\d{4}\b")
                    .unwrap(),
            },
            PiiRule {
                kind: "ssn",
                re: Regex::new(r"\b\d{3}-\d{2}-\d{4}\b").unwrap(),
            },
            PiiRule {
                kind: "ip",
                re: Regex::new(r"\b(?:(?:10|127)\.(?:\d{1,3}\.){2}\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b")
                    .unwrap(),
            },
        ]
    })
}

fn luhn_valid(digits: &str) -> bool {
    if digits.len() < 13 || digits.len() > 19 {
        return false;
    }
    let mut sum = 0u32;
    let mut alt = false;
    for ch in digits.chars().rev() {
        let Some(mut d) = ch.to_digit(10) else {
            return false;
        };
        if alt {
            d *= 2;
            if d > 9 {
                d -= 9;
            }
        }
        sum += d;
        alt = !alt;
    }
    sum % 10 == 0
}

pub fn detect_pii_types_in_text(text: &str) -> Vec<String> {
    let mut found = Vec::new();
    for rule in pii_rules() {
        for m in rule.re.find_iter(text) {
            if rule.kind == "card" {
                let digits: String = m.as_str().chars().filter(|c| c.is_ascii_digit()).collect();
                if !luhn_valid(&digits) {
                    continue;
                }
            }
            if !found.iter().any(|k| k == rule.kind) {
                found.push(rule.kind.to_string());
            }
        }
    }
    found
}

/// Scans OCR lines/words and returns normalized padded redaction boxes for any
/// word or span matching ClickVideo's 8 PII categories.
pub fn detect_pii_regions_from_ocr(lines: &[OcrLineBox], img_w: u32, img_h: u32) -> Vec<RedactionBox> {
    let fw = img_w.max(1) as f64;
    let fh = img_h.max(1) as f64;
    let mut raw_boxes: Vec<RedactionBox> = Vec::new();

    for line in lines {
        let line_types = detect_pii_types_in_text(&line.text);
        if line_types.is_empty() {
            continue;
        }
        let mut matched_any_word = false;
        for w in &line.words {
            let word_types = detect_pii_types_in_text(&w.text);
            if word_types.is_empty() {
                continue;
            }
            matched_any_word = true;
            raw_boxes.push(padded_box(w.x / fw, w.y / fh, w.w / fw, w.h / fh, word_types));
        }
        // If a pattern spanned multiple OCR words (e.g. "Bearer <token>" or spaced card),
        // redact the tight union of the line's words.
        if !matched_any_word && !line.words.is_empty() {
            let min_x = line.words.iter().map(|w| w.x).fold(f64::INFINITY, f64::min);
            let min_y = line.words.iter().map(|w| w.y).fold(f64::INFINITY, f64::min);
            let max_x = line
                .words
                .iter()
                .map(|w| w.x + w.w)
                .fold(0.0f64, f64::max);
            let max_y = line
                .words
                .iter()
                .map(|w| w.y + w.h)
                .fold(0.0f64, f64::max);
            raw_boxes.push(padded_box(
                min_x / fw,
                min_y / fh,
                (max_x - min_x) / fw,
                (max_y - min_y) / fh,
                line_types,
            ));
        }
    }

    merge_redaction_boxes(raw_boxes)
}

fn padded_box(x: f64, y: f64, w: f64, h: f64, pii_types: Vec<String>) -> RedactionBox {
    let pad_x = 0.004;
    let pad_y = 0.005;
    let nx = (x - pad_x).clamp(0.0, 1.0);
    let ny = (y - pad_y).clamp(0.0, 1.0);
    let right = (x + w + pad_x).clamp(nx + 0.002, 1.0);
    let bottom = (y + h + pad_y).clamp(ny + 0.002, 1.0);
    let r5 = |v: f64| (v * 100_000.0).round() / 100_000.0;
    RedactionBox {
        x: r5(nx),
        y: r5(ny),
        w: r5(right - nx),
        h: r5(bottom - ny),
        mode: "blur".to_string(),
        source: "auto".to_string(),
        baked: true,
        pii_types,
    }
}

fn boxes_overlap(a: &RedactionBox, b: &RedactionBox) -> bool {
    a.x <= b.x + b.w + 0.004
        && b.x <= a.x + a.w + 0.004
        && a.y <= b.y + b.h + 0.004
        && b.y <= a.y + a.h + 0.004
}

pub fn merge_redaction_boxes(mut boxes: Vec<RedactionBox>) -> Vec<RedactionBox> {
    let mut merged: Vec<RedactionBox> = Vec::new();
    for item in boxes.drain(..) {
        if let Some(existing) = merged.iter_mut().find(|m| boxes_overlap(m, &item)) {
            let nx = existing.x.min(item.x);
            let ny = existing.y.min(item.y);
            let right = (existing.x + existing.w).max(item.x + item.w);
            let bottom = (existing.y + existing.h).max(item.y + item.h);
            existing.x = nx;
            existing.y = ny;
            existing.w = right - nx;
            existing.h = bottom - ny;
            for t in item.pii_types {
                if !existing.pii_types.contains(&t) {
                    existing.pii_types.push(t);
                }
            }
        } else {
            merged.push(item);
        }
    }
    merged
}

/// Destructively rewrites RGBA pixels inside normalized regions using a separable
/// two-pass box blur whose radius scales with the region height (matching
/// `packages/core/pii-redactor.js`).
pub fn blur_rgba_regions_in_place(rgba: &mut [u8], width: u32, height: u32, regions: &[RedactionBox]) {
    let w = width as usize;
    let h = height as usize;
    if w == 0 || h == 0 || rgba.len() < w * h * 4 || regions.is_empty() {
        return;
    }

    for region in regions {
        let left = ((region.x * width as f64).floor() as isize).clamp(0, (w - 1) as isize) as usize;
        let top = ((region.y * height as f64).floor() as isize).clamp(0, (h - 1) as isize) as usize;
        let right = (((region.x + region.w) * width as f64).ceil() as isize).clamp((left + 1) as isize, w as isize) as usize;
        let bottom = (((region.y + region.h) * height as f64).ceil() as isize).clamp((top + 1) as isize, h as isize) as usize;

        let rw = right - left;
        let rh = bottom - top;
        let radius = ((rh as f64 * 0.35).round() as usize).clamp(8, 28);

        // Two separable passes (horizontal then vertical) repeated twice to collapse text contrast.
        for _ in 0..2 {
            let mut tmp = vec![0u8; rw * rh * 4];
            // Horizontal pass (samples outside rect across full image row to avoid self-averaging).
            for dy in 0..rh {
                let y = top + dy;
                for dx in 0..rw {
                    let x = left + dx;
                    let x0 = x.saturating_sub(radius);
                    let x1 = (x + radius).min(w - 1);
                    let mut sr = 0u32;
                    let mut sg = 0u32;
                    let mut sb = 0u32;
                    let count = (x1 - x0 + 1) as u32;
                    for sx in x0..=x1 {
                        let i = (y * w + sx) * 4;
                        sr += rgba[i] as u32;
                        sg += rgba[i + 1] as u32;
                        sb += rgba[i + 2] as u32;
                    }
                    let di = (dy * rw + dx) * 4;
                    tmp[di] = (sr / count) as u8;
                    tmp[di + 1] = (sg / count) as u8;
                    tmp[di + 2] = (sb / count) as u8;
                    tmp[di + 3] = 255;
                }
            }
            for dy in 0..rh {
                let y = top + dy;
                let dst_start = (y * w + left) * 4;
                let src_start = dy * rw * 4;
                rgba[dst_start..dst_start + rw * 4]
                    .copy_from_slice(&tmp[src_start..src_start + rw * 4]);
            }

            // Vertical pass.
            for dx in 0..rw {
                let x = left + dx;
                for dy in 0..rh {
                    let y = top + dy;
                    let y0 = y.saturating_sub(radius);
                    let y1 = (y + radius).min(h - 1);
                    let mut sr = 0u32;
                    let mut sg = 0u32;
                    let mut sb = 0u32;
                    let count = (y1 - y0 + 1) as u32;
                    for sy in y0..=y1 {
                        let i = (sy * w + x) * 4;
                        sr += rgba[i] as u32;
                        sg += rgba[i + 1] as u32;
                        sb += rgba[i + 2] as u32;
                    }
                    let di = (dy * rw + dx) * 4;
                    tmp[di] = (sr / count) as u8;
                    tmp[di + 1] = (sg / count) as u8;
                    tmp[di + 2] = (sb / count) as u8;
                    tmp[di + 3] = 255;
                }
            }
            for dy in 0..rh {
                let y = top + dy;
                let dst_start = (y * w + left) * 4;
                let src_start = dy * rw * 4;
                rgba[dst_start..dst_start + rw * 4]
                    .copy_from_slice(&tmp[src_start..src_start + rw * 4]);
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn run_windows_ocr(rgba: &[u8], width: u32, height: u32) -> Result<Vec<OcrLineBox>, String> {
    use windows::core::HSTRING;
    use windows::Globalization::Language;
    use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::Streams::DataWriter;

    let profile = OcrEngine::TryCreateFromUserProfileLanguages()
        .map_err(|e| format!("Windows OCR engine unavailable: {e}"))?;
    // PII patterns use Latin letters and ASCII punctuation. Add the English
    // recognizer when available because other profiles can emit full-width symbols.
    let english = Language::CreateLanguage(&HSTRING::from("en-US"))
        .ok()
        .and_then(|lang| OcrEngine::TryCreateFromLanguage(&lang).ok());
    let profile_is_english = profile.RecognizerLanguage()
        .and_then(|lang| lang.LanguageTag())
        .is_ok_and(|tag| tag.to_string().starts_with("en-"));
    let writer = DataWriter::new().map_err(|e| format!("DataWriter init failed: {e}"))?;
    let mut bgra = rgba.to_vec();
    for pixel in bgra.chunks_exact_mut(4) {
        pixel.swap(0, 2);
    }
    writer
        .WriteBytes(&bgra)
        .map_err(|e| format!("DataWriter write failed: {e}"))?;
    let buffer = writer
        .DetachBuffer()
        .map_err(|e| format!("DataWriter detach failed: {e}"))?;

    let bitmap = SoftwareBitmap::CreateCopyFromBuffer(
        &buffer,
        BitmapPixelFormat::Bgra8,
        width as i32,
        height as i32,
    )
    .map_err(|e| format!("SoftwareBitmap create failed: {e}"))?;

    let engines = if profile_is_english { vec![profile] } else {
        std::iter::once(profile).chain(english).collect()
    };
    let mut out_lines = Vec::new();
    for engine in engines {
        out_lines.extend(recognize_lines(&engine, &bitmap)?);
    }
    Ok(out_lines)
}

#[cfg(target_os = "windows")]
fn recognize_lines(
    engine: &windows::Media::Ocr::OcrEngine,
    bitmap: &windows::Graphics::Imaging::SoftwareBitmap,
) -> Result<Vec<OcrLineBox>, String> {
    let op = engine
        .RecognizeAsync(bitmap)
        .map_err(|e| format!("OCR RecognizeAsync failed: {e}"))?;
    let result = op
        .join()
        .map_err(|e| format!("OCR await failed: {e}"))?;

    let mut out_lines = Vec::new();
    let lines = result
        .Lines()
        .map_err(|e| format!("OCR Lines failed: {e}"))?;
    let line_count = lines.Size().unwrap_or(0);
    for i in 0..line_count {
        let Ok(line) = lines.GetAt(i) else { continue };
        let line_text = line.Text().map(|s| s.to_string()).unwrap_or_default();
        let mut out_words = Vec::new();
        if let Ok(words) = line.Words() {
            let word_count = words.Size().unwrap_or(0);
            for j in 0..word_count {
                let Ok(word) = words.GetAt(j) else { continue };
                let text = word.Text().map(|s| s.to_string()).unwrap_or_default();
                let Ok(rect) = word.BoundingRect() else {
                    continue;
                };
                out_words.push(OcrWordBox {
                    text,
                    x: rect.X as f64,
                    y: rect.Y as f64,
                    w: rect.Width as f64,
                    h: rect.Height as f64,
                });
            }
        }
        out_lines.push(OcrLineBox {
            text: line_text,
            words: out_words,
        });
    }
    Ok(out_lines)
}

#[cfg(not(target_os = "windows"))]
fn run_windows_ocr(_rgba: &[u8], _width: u32, _height: u32) -> Result<Vec<OcrLineBox>, String> {
    Ok(Vec::new())
}

struct OcrJob {
    app: AppHandle,
    session_id: String,
    step_id: String,
}

static OCR_TX: OnceLock<Sender<OcrJob>> = OnceLock::new();

fn pending_step<'a>(session: &'a mut Value, step_id: &str) -> Option<&'a mut Value> {
    session.get_mut("steps")?.as_array_mut()?.iter_mut().find(|step| {
        step.get("id").and_then(Value::as_str) == Some(step_id)
            && step.get("ocrStatus").and_then(Value::as_str) == Some("pending")
    })
}

fn scan_frame(bytes: &[u8]) -> Result<(Option<String>, Vec<RedactionBox>), String> {
    let decoded = image::load_from_memory(bytes).map_err(|e| e.to_string())?;
    let rgba_img = decoded.to_rgba8();
    let (width, height) = rgba_img.dimensions();
    let mut rgba = rgba_img.into_raw();
    let lines = run_windows_ocr(&rgba, width, height)?;
    let regions = detect_pii_regions_from_ocr(&lines, width, height);
    let data_url = if regions.is_empty() {
        None
    } else {
        blur_rgba_regions_in_place(&mut rgba, width, height, &regions);
        Some(encode_rgba_for_storage(&rgba, width, height)?)
    };
    Ok((data_url, regions))
}

fn finish_job(
    job: &OcrJob,
    original: Option<&[u8]>,
    result: Result<(Option<String>, Vec<RedactionBox>), String>,
) -> Result<(), String> {
    let state = job.app.state::<AppState>();
    let ws = state.workspace.lock().map_err(|e| e.to_string())?;
    let Some(mut session) = ws.get_session(&job.session_id)? else { return Ok(()) };
    let Some(step) = pending_step(&mut session, &job.step_id) else { return Ok(()) };
    if let Some(expected) = original {
        let current = ws.get_frame_raw_bytes(&job.session_id, &job.step_id)?;
        if current.as_ref().map(|(_, bytes)| bytes.as_slice()) != Some(expected) {
            return Ok(());
        }
    }

    let result = result.and_then(|(url, regions)| {
        if let Some(url) = url {
            ws.save_frame(&job.session_id, &job.step_id, &url, None)?;
        }
        Ok(regions)
    });
    let (status, regions) = match result {
        Ok(regions) => ("done", regions),
        Err(err) => {
            eprintln!("[ocr] Step processing failed: {err}");
            ("failed", Vec::new())
        }
    };
    step["ocrStatus"] = json!(status);
    if let Some(existing) = step.get_mut("regions").and_then(Value::as_array_mut) {
        for region in &regions {
            existing.push(serde_json::to_value(region).map_err(|e| e.to_string())?);
        }
    }
    if let Some(types) = step.get_mut("piiTypes").and_then(Value::as_array_mut) {
        for kind in regions.iter().flat_map(|region| &region.pii_types) {
            if !types.iter().any(|value| value.as_str() == Some(kind)) {
                types.push(json!(kind));
            }
        }
    }
    ws.save_session(session)?;
    drop(ws);
    let _ = job.app.emit(
        "clickdemo://step-ocr-updated",
        json!({
            "sessionId": job.session_id,
            "stepId": job.step_id,
            "ocrStatus": status,
            "regionCount": regions.len(),
        }),
    );
    Ok(())
}

fn process_job(job: OcrJob) -> Result<(), String> {
    let bytes = {
        let state = job.app.state::<AppState>();
        let ws = state.workspace.lock().map_err(|e| e.to_string())?;
        let Some(mut session) = ws.get_session(&job.session_id)? else { return Ok(()) };
        if pending_step(&mut session, &job.step_id).is_none() {
            return Ok(());
        }
        ws.get_frame_raw_bytes(&job.session_id, &job.step_id)
    };
    match bytes {
        Ok(Some((_, bytes))) => finish_job(&job, Some(&bytes), scan_frame(&bytes)),
        Ok(None) => finish_job(&job, None, Err("Frame missing".into())),
        Err(err) => finish_job(&job, None, Err(err)),
    }
}

fn spawn_ocr_worker() -> Sender<OcrJob> {
    let (tx, rx) = bounded::<OcrJob>(64);
    let _ = thread::Builder::new()
        .name("clickvideo-ocr-worker".to_string())
        .spawn(move || {
            while let Ok(job) = rx.recv() {
                if let Err(err) = process_job(job) {
                    eprintln!("[ocr] Could not persist OCR result: {err}");
                }
            }
        });
    tx
}

/// Queue frame references so only the active OCR job holds image bytes.
pub fn enqueue_step_ocr(app: AppHandle, session_id: String, step_id: String) {
    let tx = OCR_TX.get_or_init(spawn_ocr_worker);
    if let Err(err) = tx.try_send(OcrJob { app, session_id, step_id }) {
        let message = err.to_string();
        if let Err(err) = finish_job(&err.into_inner(), None, Err(message)) {
            eprintln!("[ocr] Could not persist queue failure: {err}");
        }
    }
}

/// Resume checks left pending when the desktop app closed.
pub fn resume_pending_jobs(app: AppHandle) {
    let _ = thread::Builder::new()
        .name("clickvideo-ocr-resume".into())
        .spawn(move || {
            let jobs = {
                let state = app.state::<AppState>();
                let Ok(ws) = state.workspace.lock() else { return };
                ws.pending_ocr_steps()
            };
            if let Ok(jobs) = jobs {
                let tx = OCR_TX.get_or_init(spawn_ocr_worker);
                for (session_id, step_id) in jobs {
                    if tx.send(OcrJob { app: app.clone(), session_id, step_id }).is_err() {
                        break;
                    }
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_pii_boxes_from_ocr_lines_and_merges_overlaps() {
        let lines = vec![
            OcrLineBox {
                text: "Email: alice@acme.dev Key: sk_live_51H8xQ2eZvKYlo2C".to_string(),
                words: vec![
                    OcrWordBox { text: "Email:".to_string(), x: 10.0, y: 20.0, w: 50.0, h: 20.0 },
                    OcrWordBox { text: "alice@acme.dev".to_string(), x: 70.0, y: 20.0, w: 120.0, h: 20.0 },
                    OcrWordBox { text: "Key:".to_string(), x: 200.0, y: 20.0, w: 30.0, h: 20.0 },
                    OcrWordBox { text: "sk_live_51H8xQ2eZvKYlo2C".to_string(), x: 240.0, y: 20.0, w: 220.0, h: 20.0 },
                ],
            },
            OcrLineBox {
                text: "Normal heading without secrets".to_string(),
                words: vec![
                    OcrWordBox { text: "Normal".to_string(), x: 10.0, y: 80.0, w: 60.0, h: 20.0 },
                ],
            },
        ];

        let boxes = detect_pii_regions_from_ocr(&lines, 1000, 500);
        assert_eq!(boxes.len(), 2);
        assert!(boxes[0].pii_types.contains(&"email".to_string()));
        assert!(boxes[1].pii_types.contains(&"api_key".to_string()));
        assert!(boxes.iter().all(|b| b.baked && b.source == "auto"));
    }

    #[test]
    fn blur_rgba_regions_destroys_high_contrast_text_inside_box_and_keeps_outside_intact() {
        let w = 200u32;
        let h = 60u32;
        let mut rgba = vec![255u8; (w * h * 4) as usize];
        // Draw high-contrast black vertical bars simulating text inside x=40..160, y=15..45.
        for y in 15..45 {
            for x in (40..160).step_by(4) {
                let i = ((y * w + x) * 4) as usize;
                rgba[i] = 0;
                rgba[i + 1] = 0;
                rgba[i + 2] = 0;
            }
        }
        // Marker pixel outside redaction box.
        let outside_i = ((5 * w + 5) * 4) as usize;
        rgba[outside_i] = 12;
        rgba[outside_i + 1] = 34;
        rgba[outside_i + 2] = 56;

        let region = RedactionBox {
            x: 36.0 / (w as f64),
            y: 12.0 / (h as f64),
            w: 128.0 / (w as f64),
            h: 36.0 / (h as f64),
            mode: "blur".to_string(),
            source: "auto".to_string(),
            baked: true,
            pii_types: vec!["email".to_string()],
        };
        blur_rgba_regions_in_place(&mut rgba, w, h, &[region]);

        // Outside pixel must remain completely untouched.
        assert_eq!(&rgba[outside_i..outside_i + 3], &[12, 34, 56]);

        // Contrast inside the blurred interior must collapse dramatically (< 40).
        let row = 30usize;
        let mut min_l = 255u8;
        let mut max_l = 0u8;
        for x in 50..150 {
            let v = rgba[(row * w as usize + x) * 4];
            min_l = min_l.min(v);
            max_l = max_l.max(v);
        }
        assert!(
            max_l - min_l < 40,
            "expected text contrast to collapse below 40, got {}",
            max_l - min_l
        );
    }
}
