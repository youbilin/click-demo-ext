use crate::capture::{get_virtual_screen_rect, set_window_exclude_from_capture, PhysicalRect};
use crate::tray::show_main_window;
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};

pub const SELECTOR_WINDOW_LABEL: &str = "selector";
pub const HUD_WINDOW_LABEL: &str = "hud";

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
    app.get_webview_window(SELECTOR_WINDOW_LABEL).is_some()
}

pub fn open_selector_overlay(app: &AppHandle, initial_mode: &str) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window(SELECTOR_WINDOW_LABEL) {
        let _ = existing.close();
    }

    if let Some(main) = app.get_webview_window("main") {
        let _ = main.hide();
    }

    let mode = match initial_mode {
        "region" | "display" => initial_mode,
        _ => "window",
    };
    let virtual_rect = get_virtual_screen_rect();
    let init_script = format!("window.__CLICKVIDEO_INITIAL_MODE__ = {mode:?};");

    let window = match WebviewWindowBuilder::new(
        app,
        SELECTOR_WINDOW_LABEL,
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
    .build()
    {
        Ok(win) => win,
        Err(e) => {
            show_main_window(app);
            return Err(format!("Failed to create selector overlay: {e}"));
        }
    };

    let _ = window.set_position(PhysicalPosition::new(virtual_rect.x, virtual_rect.y));
    let _ = window.set_size(PhysicalSize::new(
        virtual_rect.width.max(320) as u32,
        virtual_rect.height.max(240) as u32,
    ));
    apply_exclude_from_capture(&window);
    let _ = window.show();
    let _ = window.set_focus();
    Ok(())
}

pub fn close_selector_overlay(app: &AppHandle, restore_main: bool) {
    if let Some(window) = app.get_webview_window(SELECTOR_WINDOW_LABEL) {
        let _ = window.close();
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
    .inner_size(348.0, 56.0)
    .visible(false)
    .build()
    .map_err(|e| format!("Failed to create recording HUD: {e}"))?;

    let scale = window.scale_factor().unwrap_or(1.0);
    let hud_w = (348.0 * scale).round() as i32;
    let hud_h = (56.0 * scale).round() as i32;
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
