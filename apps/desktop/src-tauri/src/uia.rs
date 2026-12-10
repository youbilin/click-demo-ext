use crate::capture::PhysicalRect;
use crossbeam_channel::{bounded, Sender};
use std::collections::VecDeque;
use std::sync::OnceLock;
use std::thread;
use std::time::Duration;

const UIA_QUERY_TIMEOUT: Duration = Duration::from_millis(80);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TargetRectSource {
    Uia,
    Ocr,
    Contour,
}

impl TargetRectSource {
    pub fn as_str(&self) -> &'static str {
        match self {
            TargetRectSource::Uia => "uia",
            TargetRectSource::Ocr => "ocr",
            TargetRectSource::Contour => "contour",
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct UiaElementInfo {
    pub control_name: String,
    pub control_type: String,
    pub bounding_rect: Option<PhysicalRect>,
    pub is_password: bool,
    pub is_editable: bool,
    pub value: Option<String>,
}

/// Returns true for standard UIA text-entry control types.
pub fn is_editable_control_type(control_type: &str) -> bool {
    matches!(control_type.trim(), "Edit" | "Document" | "ComboBox")
}

#[derive(Debug, Clone, Copy)]
pub struct NormalizedRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Projects a physical UIA bounding rectangle into normalized 0..1 coordinates
/// relative to the capture canvas. Rejects degenerate or full-canvas boxes.
pub fn normalize_uia_rect(
    element_rect: PhysicalRect,
    capture_rect: PhysicalRect,
) -> Option<NormalizedRect> {
    if !element_rect.is_valid() || !capture_rect.is_valid() {
        return None;
    }
    let cap_left = capture_rect.x;
    let cap_top = capture_rect.y;
    let cap_right = capture_rect.x + capture_rect.width;
    let cap_bottom = capture_rect.y + capture_rect.height;

    let left = element_rect.x.max(cap_left).min(cap_right);
    let top = element_rect.y.max(cap_top).min(cap_bottom);
    let right = (element_rect.x + element_rect.width)
        .max(left)
        .min(cap_right);
    let bottom = (element_rect.y + element_rect.height)
        .max(top)
        .min(cap_bottom);

    let w = (right - left) as f64 / (capture_rect.width as f64);
    let h = (bottom - top) as f64 / (capture_rect.height as f64);
    if w < 0.004 || h < 0.004 || (w > 0.92 && h > 0.92) {
        return None;
    }
    let round5 = |v: f64| (v * 100_000.0).round() / 100_000.0;
    Some(NormalizedRect {
        x: round5(((left - cap_left) as f64 / (capture_rect.width as f64)).clamp(0.0, 1.0)),
        y: round5(((top - cap_top) as f64 / (capture_rect.height as f64)).clamp(0.0, 1.0)),
        w: round5(w.clamp(0.002, 1.0)),
        h: round5(h.clamp(0.002, 1.0)),
    })
}

/// Filters out giant container/pane UIA rects (common in Chromium/Electron/custom
/// canvas apps) so OCR or local visual contour detection can take over.
pub fn is_useful_uia_rect(rect: NormalizedRect, control_type: &str) -> bool {
    let area = rect.w * rect.h;
    if !rect.w.is_finite()
        || !rect.h.is_finite()
        || rect.w < 0.004
        || rect.h < 0.004
        || (rect.w > 0.85 && rect.h > 0.75)
        || area > 0.45
    {
        return false;
    }
    if matches!(
        control_type.trim(),
        "" | "Window" | "Document" | "Pane" | "Group" | "Control"
    ) && (area > 0.28 || rect.w > 0.72 || rect.h > 0.55)
    {
        return false;
    }
    true
}

/// Normalizes a physical UIA bounding rect and drops oversized container frames.
pub fn normalize_uia_control_rect(
    element_rect: PhysicalRect,
    capture_rect: PhysicalRect,
    control_type: &str,
) -> Option<NormalizedRect> {
    normalize_uia_rect(element_rect, capture_rect)
        .filter(|rect| is_useful_uia_rect(*rect, control_type))
}

#[inline]
fn rgba_rgb(rgba: &[u8], width: u32, x: i32, y: i32) -> [i32; 3] {
    let i = ((y as usize) * (width as usize) + (x as usize)) * 4;
    [rgba[i] as i32, rgba[i + 1] as i32, rgba[i + 2] as i32]
}

#[inline]
fn color_dist(a: [i32; 3], b: [i32; 3]) -> i32 {
    (a[0] - b[0]).abs() + (a[1] - b[1]).abs() + (a[2] - b[2]).abs()
}

/// Fast local visual contour / button bounding-box detector around normalized click
/// `(nx, ny)` in `rgba`. Bridges small anti-aliased strokes and inner glyphs while
/// rejecting uniform blank backgrounds and large panel interiors.
pub fn detect_local_contour_rect(
    rgba: &[u8],
    width: u32,
    height: u32,
    nx: f64,
    ny: f64,
) -> Option<NormalizedRect> {
    if width < 32
        || height < 32
        || !nx.is_finite()
        || !ny.is_finite()
        || rgba.len() < (width as usize).saturating_mul(height as usize).saturating_mul(4)
    {
        return None;
    }

    let w_i = width as i32;
    let h_i = height as i32;
    let cx = ((nx.clamp(0.0, 1.0) * width as f64).round() as i32).clamp(0, w_i - 1);
    let cy = ((ny.clamp(0.0, 1.0) * height as f64).round() as i32).clamp(0, h_i - 1);

    let max_dx = ((width as f64) * 0.22).clamp(48.0, 260.0) as i32;
    let max_dy = ((height as f64) * 0.10).clamp(24.0, 96.0) as i32;
    let x0 = (cx - max_dx).max(0);
    let x1 = (cx + max_dx).min(w_i - 1);
    let y0 = (cy - max_dy).max(0);
    let y1 = (cy + max_dy).min(h_i - 1);
    let grid_w = (x1 - x0 + 1) as usize;
    let grid_h = (y1 - y0 + 1) as usize;
    if grid_w < 8 || grid_h < 8 {
        return None;
    }

    // Channel-wise median across perimeter samples estimates local background robustly.
    let mut rs = Vec::with_capacity(36);
    let mut gs = Vec::with_capacity(36);
    let mut bs = Vec::with_capacity(36);
    let step_x = ((x1 - x0) / 8).max(1);
    let step_y = ((y1 - y0) / 8).max(1);
    let mut push_bg = |px: i32, py: i32| {
        let rgb = rgba_rgb(rgba, width, px, py);
        rs.push(rgb[0]);
        gs.push(rgb[1]);
        bs.push(rgb[2]);
    };
    let mut sx = x0;
    while sx <= x1 {
        push_bg(sx, y0);
        push_bg(sx, y1);
        sx += step_x;
    }
    let mut sy = y0;
    while sy <= y1 {
        push_bg(x0, sy);
        push_bg(x1, sy);
        sy += step_y;
    }
    if rs.is_empty() {
        return None;
    }
    rs.sort_unstable();
    gs.sort_unstable();
    bs.sort_unstable();
    let mid = rs.len() / 2;
    let bg = [rs[mid], gs[mid], bs[mid]];

    let mut visited = vec![false; grid_w * grid_h];
    let mut queue: VecDeque<(i32, i32)> = VecDeque::with_capacity(256);
    for dy in -3..=3 {
        for dx in -3..=3 {
            let px = cx + dx;
            let py = cy + dy;
            if px < x0 || px > x1 || py < y0 || py > y1 {
                continue;
            }
            if color_dist(rgba_rgb(rgba, width, px, py), bg) >= 36 {
                let idx = ((py - y0) as usize) * grid_w + ((px - x0) as usize);
                if !visited[idx] {
                    visited[idx] = true;
                    queue.push_back((px, py));
                }
            }
        }
    }
    if queue.len() < 4 {
        return None;
    }

    let mut min_x = cx;
    let mut max_x = cx;
    let mut min_y = cy;
    let mut max_y = cy;
    let mut expanded = 0usize;
    const MAX_EXPANDED: usize = 28_000;

    while let Some((px, py)) = queue.pop_front() {
        min_x = min_x.min(px);
        max_x = max_x.max(px);
        min_y = min_y.min(py);
        max_y = max_y.max(py);
        expanded += 1;
        if expanded >= MAX_EXPANDED {
            return None;
        }
        for dy in -2..=2 {
            let npy = py + dy;
            if npy < y0 || npy > y1 {
                continue;
            }
            for dx in -2..=2 {
                if dx == 0 && dy == 0 {
                    continue;
                }
                let npx = px + dx;
                if npx < x0 || npx > x1 {
                    continue;
                }
                let idx = ((npy - y0) as usize) * grid_w + ((npx - x0) as usize);
                if visited[idx] {
                    continue;
                }
                if color_dist(rgba_rgb(rgba, width, npx, npy), bg) >= 30 {
                    visited[idx] = true;
                    queue.push_back((npx, npy));
                }
            }
        }
    }

    let touches_all_edges =
        min_x <= x0 + 1 && max_x >= x1 - 1 && min_y <= y0 + 1 && max_y >= y1 - 1;
    let bw = max_x - min_x + 1;
    let bh = max_y - min_y + 1;
    if touches_all_edges
        || ((bw as f64) > (grid_w as f64) * 0.92 && (bh as f64) > (grid_h as f64) * 0.92)
        || bw < 12
        || bh < 10
    {
        return None;
    }

    let left = (min_x - 3).max(0) as f64;
    let top = (min_y - 3).max(0) as f64;
    let right = (max_x + 4).min(w_i) as f64;
    let bottom = (max_y + 4).min(h_i) as f64;
    let round5 = |v: f64| (v * 100_000.0).round() / 100_000.0;
    let nw = round5(((right - left) / width as f64).clamp(0.0, 1.0));
    let nh = round5(((bottom - top) / height as f64).clamp(0.0, 1.0));
    if nw < 0.008 || nh < 0.01 || nw * nh > 0.25 {
        return None;
    }

    Some(NormalizedRect {
        x: round5((left / width as f64).clamp(0.0, 1.0)),
        y: round5((top / height as f64).clamp(0.0, 1.0)),
        w: nw,
        h: nh,
    })
}

/// Context-aware zoom multiplier mirroring `packages/core/motion-engine.js` `suggestScaleForStep`.
pub fn suggest_scale_for_nrect(nrect: Option<NormalizedRect>) -> (bool, f64) {
    let Some(r) = nrect else {
        return (true, 1.6);
    };
    let area = r.w * r.h;
    if area >= 0.16 || (r.w > 0.78 && r.h > 0.25) {
        return (false, 1.0);
    }
    let fit_cap = (0.82 / r.w.max(0.1))
        .min(0.78 / r.h.max(0.1))
        .clamp(1.0, 2.15);
    let raw = if area >= 0.08 {
        1.2
    } else if area >= 0.025 || r.w >= 0.42 {
        (1.35 + (0.08 - area) * 3.5).clamp(1.35, 1.6)
    } else if r.h <= 0.06 || r.w <= 0.06 {
        1.85
    } else {
        (1.5 + (0.03 - area) * 10.0).clamp(1.45, 1.85)
    };
    let final_scale = ((raw.min(fit_cap)) * 100.0).round() / 100.0;
    (final_scale > 1.04, final_scale)
}

pub fn control_type_name(id: i32) -> &'static str {
    match id {
        50000 => "Button",
        50002 => "CheckBox",
        50003 => "ComboBox",
        50004 => "Edit",
        50005 => "Hyperlink",
        50006 => "Image",
        50007 => "ListItem",
        50008 => "List",
        50009 => "Menu",
        50010 => "MenuBar",
        50011 => "MenuItem",
        50013 => "RadioButton",
        50015 => "Slider",
        50018 => "Tab",
        50019 => "TabItem",
        50020 => "Text",
        50021 => "ToolBar",
        50023 => "Tree",
        50024 => "TreeItem",
        50026 => "Group",
        50030 => "Document",
        50031 => "SplitButton",
        50032 => "Window",
        50033 => "Pane",
        _ => "Control",
    }
}

#[cfg(target_os = "windows")]
mod win_uia {
    use super::*;
    use windows::Win32::Foundation::POINT;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::UI::Accessibility::{
        CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationValuePattern,
        UIA_ValuePatternId,
    };

    enum UiaQueryKind {
        AtPoint { px: i32, py: i32 },
        Focused,
    }

    struct UiaRequest {
        kind: UiaQueryKind,
        reply: Sender<Option<UiaElementInfo>>,
    }

    static UIA_TX: OnceLock<Sender<UiaRequest>> = OnceLock::new();

    unsafe fn read_uia_element_info(el: &IUIAutomationElement) -> UiaElementInfo {
        let control_name = el
            .CurrentName()
            .map(|b| b.to_string().trim().chars().take(120).collect::<String>())
            .unwrap_or_default();
        let control_type = el
            .CurrentControlType()
            .map(|ct| control_type_name(ct.0).to_string())
            .unwrap_or_else(|_| "Control".to_string());
        let bounding_rect = el.CurrentBoundingRectangle().ok().and_then(|r| {
            let pr = PhysicalRect {
                x: r.left,
                y: r.top,
                width: r.right - r.left,
                height: r.bottom - r.top,
            };
            if pr.is_valid() {
                Some(pr)
            } else {
                None
            }
        });
        let is_password = el
            .CurrentIsPassword()
            .map(|b| b.as_bool())
            .unwrap_or(false);

        let mut is_editable = is_password || is_editable_control_type(&control_type);
        let mut value = None;

        // Security redline: NEVER read ValuePattern plaintext when the control is a password field.
        if !is_password {
            if let Ok(vp) = el.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
            {
                let read_only = vp.CurrentIsReadOnly().map(|b| b.as_bool()).unwrap_or(false);
                if !read_only {
                    is_editable = true;
                }
                if let Ok(raw) = vp.CurrentValue() {
                    let text: String = raw.to_string().chars().take(2000).collect();
                    if !text.is_empty() {
                        value = Some(text);
                    }
                }
            }
        }

        UiaElementInfo {
            control_name,
            control_type,
            bounding_rect,
            is_password,
            is_editable,
            value,
        }
    }

    fn spawn_uia_worker() -> Sender<UiaRequest> {
        let (tx, rx) = bounded::<UiaRequest>(16);
        let _ = thread::Builder::new()
            .name("clickvideo-uia-sta".to_string())
            .spawn(move || unsafe {
                let com_ok = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
                let automation: Option<IUIAutomation> =
                    CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok();

                while let Ok(req) = rx.recv() {
                    let result = automation.as_ref().and_then(|uia| {
                        let el = match req.kind {
                            UiaQueryKind::AtPoint { px, py } => {
                                uia.ElementFromPoint(POINT { x: px, y: py }).ok()?
                            }
                            UiaQueryKind::Focused => uia.GetFocusedElement().ok()?,
                        };
                        Some(read_uia_element_info(&el))
                    });
                    let _ = req.reply.send(result);
                }

                drop(automation);
                if com_ok {
                    CoUninitialize();
                }
            });
        tx
    }

    fn send_query(kind: UiaQueryKind) -> Option<UiaElementInfo> {
        let tx = UIA_TX.get_or_init(spawn_uia_worker);
        let (reply_tx, reply_rx) = bounded(1);
        if tx
            .try_send(UiaRequest {
                kind,
                reply: reply_tx,
            })
            .is_err()
        {
            return None;
        }
        reply_rx.recv_timeout(UIA_QUERY_TIMEOUT).ok().flatten()
    }

    /// Queries the UIA control at `(px, py)` on a dedicated STA thread with an
    /// 80ms hard timeout so slow or legacy apps never stall recording.
    pub fn query_element_at_point(px: i32, py: i32) -> Option<UiaElementInfo> {
        send_query(UiaQueryKind::AtPoint { px, py })
    }

    /// Queries the currently focused UIA control on the dedicated STA thread.
    pub fn query_focused_element() -> Option<UiaElementInfo> {
        send_query(UiaQueryKind::Focused)
    }
}

#[cfg(target_os = "windows")]
pub fn query_element_at_point(px: i32, py: i32) -> Option<UiaElementInfo> {
    win_uia::query_element_at_point(px, py)
}

#[cfg(not(target_os = "windows"))]
pub fn query_element_at_point(_px: i32, _py: i32) -> Option<UiaElementInfo> {
    None
}

#[cfg(target_os = "windows")]
pub fn query_focused_element() -> Option<UiaElementInfo> {
    win_uia::query_focused_element()
}

#[cfg(not(target_os = "windows"))]
pub fn query_focused_element() -> Option<UiaElementInfo> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_uia_bounding_rect_and_rejects_full_window_boxes() {
        let cap = PhysicalRect {
            x: 100,
            y: 50,
            width: 1000,
            height: 800,
        };
        let btn = PhysicalRect {
            x: 300,
            y: 250,
            width: 120,
            height: 40,
        };
        let n = normalize_uia_rect(btn, cap).unwrap();
        assert!((n.x - 0.2).abs() < 1e-5);
        assert!((n.y - 0.25).abs() < 1e-5);
        assert!((n.w - 0.12).abs() < 1e-5);
        assert!((n.h - 0.05).abs() < 1e-5);

        let (zoom_en, scale) = suggest_scale_for_nrect(Some(n));
        assert!(zoom_en);
        assert!(scale >= 1.7);

        // Giant container covering almost entire canvas should be rejected.
        assert!(normalize_uia_rect(cap, cap).is_none());
    }

    #[test]
    fn rejects_oversized_pane_and_detects_local_button_and_icon_contours() {
        let cap = PhysicalRect {
            x: 0,
            y: 0,
            width: 1000,
            height: 800,
        };
        let pane = PhysicalRect {
            x: 20,
            y: 40,
            width: 900,
            height: 700,
        };
        assert!(normalize_uia_control_rect(pane, cap, "Pane").is_none());

        let ok_btn = PhysicalRect {
            x: 420,
            y: 360,
            width: 140,
            height: 40,
        };
        assert!(normalize_uia_control_rect(ok_btn, cap, "Button").is_some());

        // Solid colored pill button on white background with white inner label text.
        let w = 400u32;
        let h = 240u32;
        let mut rgba = vec![248u8; (w * h * 4) as usize];
        for y in 100..136 {
            for x in 140..250 {
                let i = ((y * w + x) * 4) as usize;
                rgba[i] = 37;
                rgba[i + 1] = 99;
                rgba[i + 2] = 235;
                rgba[i + 3] = 255;
            }
        }
        // Inner white glyph strokes inside the button
        for y in 112..124 {
            for x in 175..215 {
                let i = ((y * w + x) * 4) as usize;
                rgba[i] = 255;
                rgba[i + 1] = 255;
                rgba[i + 2] = 255;
            }
        }
        let detected = detect_local_contour_rect(&rgba, w, h, 160.0 / w as f64, 118.0 / h as f64)
            .expect("should detect solid button contour");
        assert!((detected.x * w as f64 - 137.0).abs() <= 4.0);
        assert!((detected.y * h as f64 - 97.0).abs() <= 4.0);
        assert!((detected.w * w as f64 - 117.0).abs() <= 6.0);
        assert!((detected.h * h as f64 - 43.0).abs() <= 6.0);

        // Blank area returns None.
        assert!(detect_local_contour_rect(&rgba, w, h, 30.0 / w as f64, 30.0 / h as f64).is_none());
    }
}
