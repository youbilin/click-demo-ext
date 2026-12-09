use crate::capture::{
    get_virtual_screen_rect, list_capture_targets, set_window_exclude_from_capture, MonitorInfo,
    PhysicalRect,
};
use crate::tray::show_main_window;
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};

pub const SELECTOR_WINDOW_PREFIX: &str = "selector-";
pub const HUD_WINDOW_LABEL: &str = "hud";
const HUD_LOGICAL_WIDTH: f64 = 424.0;
const HUD_LOGICAL_HEIGHT: f64 = 56.0;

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

pub fn is_selector_open(app: &AppHandle) -> bool {
    app.webview_windows()
        .keys()
        .any(|label| label == "selector" || label.starts_with(SELECTOR_WINDOW_PREFIX))
}

/// Spawns one independent transparent selector overlay per physical monitor so
/// heterogeneous multi-monitor DPI scaling (e.g. 150% + 100%) stays pixel-exact.
pub fn open_selector_overlay(app: &AppHandle, initial_mode: &str) -> Result<(), String> {
    close_selector_overlay(app, false);

    if let Some(main) = app.get_webview_window("main") {
        let _ = main.hide();
    }

    let mode = match initial_mode {
        "region" | "display" => initial_mode,
        _ => "window",
    };

    let targets = list_capture_targets();
    let monitors: Vec<MonitorInfo> = if targets.monitors.is_empty() {
        let vs = get_virtual_screen_rect();
        vec![MonitorInfo {
            id: "display_0".to_string(),
            name: "Primary Display".to_string(),
            x: vs.x,
            y: vs.y,
            width: vs.width.max(320),
            height: vs.height.max(240),
            is_primary: true,
            scale_factor: 1.0,
        }]
    } else {
        targets.monitors
    };

    let mut created_any = false;
    let mut primary_win: Option<tauri::WebviewWindow> = None;

    for (idx, mon) in monitors.iter().enumerate() {
        let label = format!("{SELECTOR_WINDOW_PREFIX}{idx}");
        let monitor_json = serde_json::json!({
            "id": mon.id,
            "name": mon.name,
            "x": mon.x,
            "y": mon.y,
            "width": mon.width,
            "height": mon.height,
            "isPrimary": mon.is_primary,
            "index": idx,
        });
        let init_script = format!(
            "window.__CLICKVIDEO_INITIAL_MODE__ = {mode:?}; window.__CLICKVIDEO_MONITOR__ = {monitor_json};"
        );

        let built = WebviewWindowBuilder::new(
            app,
            &label,
            WebviewUrl::App("overlay/selector.html".into()),
        )
        .title("ClickVideo Capture Selector")
        .initialization_script(&init_script)
        .transparent(true)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .resizable(false)
        .visible(false)
        .build();

        match built {
            Ok(window) => {
                let _ = window.set_position(PhysicalPosition::new(mon.x, mon.y));
                let _ = window.set_size(PhysicalSize::new(
                    mon.width.max(320) as u32,
                    mon.height.max(240) as u32,
                ));
                apply_exclude_from_capture(&window);
                let _ = window.show();
                if mon.is_primary || primary_win.is_none() {
                    primary_win = Some(window);
                }
                created_any = true;
            }
            Err(err) => {
                eprintln!("[ClickVideo] selector overlay #{idx} error: {err}");
            }
        }
    }

    if !created_any {
        show_main_window(app);
        return Err("Failed to create selector overlay on any monitor".to_string());
    }

    if let Some(win) = primary_win {
        let _ = win.set_focus();
    }
    Ok(())
}

pub fn close_selector_overlay(app: &AppHandle, restore_main: bool) {
    let labels: Vec<String> = app
        .webview_windows()
        .keys()
        .filter(|l| *l == "selector" || l.starts_with(SELECTOR_WINDOW_PREFIX))
        .cloned()
        .collect();
    for label in labels {
        if let Some(window) = app.get_webview_window(&label) {
            let _ = window.close();
        }
    }
    if restore_main {
        show_main_window(app);
    }
}

pub fn open_hud_window(app: &AppHandle, anchor_rect: PhysicalRect) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window(HUD_WINDOW_LABEL) {
        let _ = existing.close();
    }

    let window = WebviewWindowBuilder::new(
        app,
        HUD_WINDOW_LABEL,
        WebviewUrl::App("overlay/hud.html".into()),
    )
    .title("ClickVideo Recording HUD")
    .transparent(true)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .shadow(false)
    .resizable(false)
    .inner_size(HUD_LOGICAL_WIDTH, HUD_LOGICAL_HEIGHT)
    .visible(false)
    .build()
    .map_err(|e| format!("Failed to create recording HUD: {e}"))?;

    let scale = window.scale_factor().unwrap_or(1.0);
    let hud_w = (HUD_LOGICAL_WIDTH * scale).round() as i32;
    let hud_h = (HUD_LOGICAL_HEIGHT * scale).round() as i32;
    let margin = (24.0 * scale).round() as i32;
    let bottom_clear = (68.0 * scale).round() as i32;
    let vs = get_virtual_screen_rect();
    let raw_x = anchor_rect.x + ((anchor_rect.width - hud_w) / 2).max(0);
    let raw_y = anchor_rect.y + anchor_rect.height - hud_h - bottom_clear;
    let max_x = (vs.x + vs.width - hud_w - margin).max(vs.x + margin);
    let max_y = (vs.y + vs.height - hud_h - bottom_clear).max(vs.y + margin);
    let x = raw_x.clamp(vs.x + margin, max_x);
    let y = raw_y.clamp(vs.y + margin, max_y);

    let _ = window.set_position(PhysicalPosition::new(x, y));
    apply_exclude_from_capture(&window);
    let _ = window.show();
    Ok(())
}

pub fn close_hud_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(HUD_WINDOW_LABEL) {
        let _ = window.close();
    }
}
