use crate::overlay::{close_selector_overlay, is_selector_open, open_selector_overlay};
use crate::workspace::DesktopConfig;
use crate::AppState;
use std::path::Path;
use tauri::menu::{CheckMenuItem, CheckMenuItemBuilder, MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Wry};
use tauri_plugin_autostart::ManagerExt as AutostartExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

pub const TRAY_ID: &str = "clickvideo-tray";
pub const MENU_OPEN_STUDIO: &str = "open_studio";
pub const MENU_TOGGLE_RECORDING: &str = "toggle_recording";
pub const MENU_OPEN_WORKSPACE: &str = "open_workspace";
pub const MENU_CLOSE_TO_TRAY: &str = "toggle_close_to_tray";
pub const MENU_AUTOSTART: &str = "toggle_autostart";
pub const MENU_QUIT: &str = "quit_app";

pub struct TrayMenuHandles {
    pub close_to_tray: CheckMenuItem<Wry>,
    pub autostart: CheckMenuItem<Wry>,
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        #[cfg(target_os = "windows")]
        {
            if let Ok(hwnd) = window.hwnd() {
                unsafe {
                    use windows::Win32::Foundation::HWND;
                    use windows::Win32::UI::WindowsAndMessaging::{
                        SetForegroundWindow, ShowWindow, SW_RESTORE,
                    };
                    let handle = HWND(hwnd.0 as *mut std::ffi::c_void);
                    let _ = ShowWindow(handle, SW_RESTORE);
                    let _ = SetForegroundWindow(handle);
                }
            }
        }
    }
}

/// Runs off the Windows UI main thread so creating/destroying WebviewWindows
/// (`WebviewWindowBuilder::build`) or joining worker threads never deadlocks
/// the Win32 event loop (tray callbacks & global shortcuts run on the main thread).
pub fn trigger_toggle_recording_flow(app: &AppHandle) {
    let app_handle = app.clone();
    let _ = std::thread::Builder::new()
        .name("clickvideo-toggle-rec".to_string())
        .spawn(move || {
            let state = app_handle.state::<AppState>();
            if state.recording.is_recording() {
                let _ = state.recording.stop_recording(&app_handle);
                return;
            }
            if is_selector_open(&app_handle) {
                state.recording.clear_recording_intent();
                close_selector_overlay(&app_handle, true);
                return;
            }
            state.recording.clear_recording_intent();
            if let Err(err) = open_selector_overlay(&app_handle, "window") {
                eprintln!("[ClickVideo] open_selector_overlay error: {err}");
                show_main_window(&app_handle);
            }
        });
}

pub fn open_folder_in_explorer(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer.exe")
            .arg(path)
            .spawn()
            .map_err(|e| format!("Failed to open Explorer: {e}"))?;
        return Ok(());
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
        Ok(())
    }
}

pub fn apply_autostart(app: &AppHandle, enabled: bool) -> Result<(), String> {
    let autolaunch = app.autolaunch();
    if enabled {
        autolaunch
            .enable()
            .map_err(|e| format!("Failed to enable autostart: {e}"))?;
    } else if autolaunch.is_enabled().unwrap_or(false) {
        autolaunch
            .disable()
            .map_err(|e| format!("Failed to disable autostart: {e}"))?;
    }
    Ok(())
}

pub fn register_shortcut(app: &AppHandle, shortcut: &str) -> Result<(), String> {
    let parsed: Shortcut = shortcut
        .trim()
        .parse()
        .map_err(|e| format!("Invalid shortcut '{shortcut}': {e}"))?;
    app.global_shortcut()
        .register(parsed)
        .map_err(|e| format!("Failed to register global shortcut '{shortcut}': {e}"))
}

pub fn reregister_shortcut(
    app: &AppHandle,
    old_shortcut: &str,
    new_shortcut: &str,
) -> Result<(), String> {
    if old_shortcut.trim().eq_ignore_ascii_case(new_shortcut.trim()) {
        return Ok(());
    }
    if let Ok(old_parsed) = old_shortcut.trim().parse::<Shortcut>() {
        let _ = app.global_shortcut().unregister(old_parsed);
    }
    if let Err(err) = register_shortcut(app, new_shortcut) {
        let _ = register_shortcut(app, old_shortcut);
        return Err(err);
    }
    Ok(())
}

pub fn setup_tray(app: &AppHandle, config: &DesktopConfig) -> Result<TrayMenuHandles, String> {
    let open_studio = MenuItemBuilder::with_id(MENU_OPEN_STUDIO, "打开 ClickVideo Studio")
        .build(app)
        .map_err(|e| format!("Failed to build tray menu item: {e}"))?;
    let toggle_recording =
        MenuItemBuilder::with_id(MENU_TOGGLE_RECORDING, "开始 / 停止录制")
            .build(app)
            .map_err(|e| format!("Failed to build tray menu item: {e}"))?;
    let open_workspace =
        MenuItemBuilder::with_id(MENU_OPEN_WORKSPACE, "打开本地工作区目录")
            .build(app)
            .map_err(|e| format!("Failed to build tray menu item: {e}"))?;
    let close_to_tray = CheckMenuItemBuilder::with_id(MENU_CLOSE_TO_TRAY, "关闭时最小化到托盘")
        .checked(config.close_to_tray)
        .build(app)
        .map_err(|e| format!("Failed to build tray check item: {e}"))?;
    let autostart = CheckMenuItemBuilder::with_id(MENU_AUTOSTART, "开机自启")
        .checked(config.autostart)
        .build(app)
        .map_err(|e| format!("Failed to build tray check item: {e}"))?;
    let quit_app = MenuItemBuilder::with_id(MENU_QUIT, "彻底退出 ClickVideo")
        .build(app)
        .map_err(|e| format!("Failed to build tray menu item: {e}"))?;

    let menu = MenuBuilder::new(app)
        .item(&open_studio)
        .item(&toggle_recording)
        .item(&open_workspace)
        .separator()
        .item(&close_to_tray)
        .item(&autostart)
        .separator()
        .item(&quit_app)
        .build()
        .map_err(|e| format!("Failed to build tray menu: {e}"))?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip("ClickVideo Studio")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            let state = app.state::<AppState>();
            match event.id().as_ref() {
                MENU_OPEN_STUDIO => show_main_window(app),
                MENU_TOGGLE_RECORDING => trigger_toggle_recording_flow(app),
                MENU_OPEN_WORKSPACE => {
                    if let Ok(ws) = state.workspace.lock() {
                        let _ = open_folder_in_explorer(&ws.workspace_path());
                    }
                }
                MENU_CLOSE_TO_TRAY => {
                    if let Ok(mut ws) = state.workspace.lock() {
                        let next = !ws.config().close_to_tray;
                        if let Ok(updated) =
                            ws.update_config(crate::workspace::DesktopConfigPatch {
                                close_to_tray: Some(next),
                                ..Default::default()
                            })
                        {
                            if let Ok(handles) = state.tray_items.lock() {
                                if let Some(h) = handles.as_ref() {
                                    let _ = h.close_to_tray.set_checked(updated.close_to_tray);
                                }
                            }
                        }
                    }
                }
                MENU_AUTOSTART => {
                    let next = state
                        .workspace
                        .lock()
                        .map(|ws| !ws.config().autostart)
                        .unwrap_or(false);
                    if apply_autostart(app, next).is_ok() {
                        if let Ok(mut ws) = state.workspace.lock() {
                            if let Ok(updated) =
                                ws.update_config(crate::workspace::DesktopConfigPatch {
                                    autostart: Some(next),
                                    ..Default::default()
                                })
                            {
                                if let Ok(handles) = state.tray_items.lock() {
                                    if let Some(h) = handles.as_ref() {
                                        let _ = h.autostart.set_checked(updated.autostart);
                                    }
                                }
                            }
                        }
                    }
                }
                MENU_QUIT => {
                    let app_handle = app.clone();
                    let _ = std::thread::spawn(move || {
                        let st = app_handle.state::<AppState>();
                        let _ = st.recording.stop_recording(&app_handle);
                        crate::teleprompter::close_teleprompter_window(&app_handle);
                        st.engine.stop();
                        st.is_quitting
                            .store(true, std::sync::atomic::Ordering::SeqCst);
                        app_handle.exit(0);
                    });
                }
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            }
            | TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    builder
        .build(app)
        .map_err(|e| format!("Failed to create tray icon: {e}"))?;

    Ok(TrayMenuHandles {
        close_to_tray,
        autostart,
    })
}
