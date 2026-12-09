use crate::capture::PhysicalRect;
use crossbeam_channel::{bounded, Sender};
use std::sync::OnceLock;
use std::thread;
use std::time::Duration;

const UIA_QUERY_TIMEOUT: Duration = Duration::from_millis(80);

#[derive(Debug, Clone, Default)]
pub struct UiaElementInfo {
    pub control_name: String,
    pub control_type: String,
    pub bounding_rect: Option<PhysicalRect>,
    pub is_password: bool,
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
    use windows::Win32::UI::Accessibility::{CUIAutomation, IUIAutomation};

    struct UiaRequest {
        px: i32,
        py: i32,
        reply: Sender<Option<UiaElementInfo>>,
    }

    static UIA_TX: OnceLock<Sender<UiaRequest>> = OnceLock::new();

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
                        let el = uia
                            .ElementFromPoint(POINT {
                                x: req.px,
                                y: req.py,
                            })
                            .ok()?;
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

                        Some(UiaElementInfo {
                            control_name,
                            control_type,
                            bounding_rect,
                            is_password,
                        })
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

    /// Queries the UIA control at `(px, py)` on a dedicated STA thread with an
    /// 80ms hard timeout so slow or legacy apps never stall recording.
    pub fn query_element_at_point(px: i32, py: i32) -> Option<UiaElementInfo> {
        let tx = UIA_TX.get_or_init(spawn_uia_worker);
        let (reply_tx, reply_rx) = bounded(1);
        if tx
            .try_send(UiaRequest {
                px,
                py,
                reply: reply_tx,
            })
            .is_err()
        {
            return None;
        }
        reply_rx.recv_timeout(UIA_QUERY_TIMEOUT).ok().flatten()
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
}
