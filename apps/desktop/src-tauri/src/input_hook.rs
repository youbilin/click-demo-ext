use crossbeam_channel::Sender;
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MouseButtonKind {
    Left,
    Right,
}

#[derive(Debug, Clone)]
pub enum RawInputEvent {
    MouseClick {
        x: i32,
        y: i32,
        button: MouseButtonKind,
        timestamp_ms: u64,
    },
    KeyCombo {
        keys: Vec<String>,
        display: String,
        cursor_x: i32,
        cursor_y: i32,
        timestamp_ms: u64,
    },
    EnterAfterTyping {
        cursor_x: i32,
        cursor_y: i32,
        timestamp_ms: u64,
        key_count: u32,
    },
    TabAfterTyping {
        cursor_x: i32,
        cursor_y: i32,
        timestamp_ms: u64,
        key_count: u32,
    },
    TypingActivity {
        cursor_x: i32,
        cursor_y: i32,
        timestamp_ms: u64,
        key_count: u32,
    },
}

pub fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Normalizes a shortcut string like `"Alt+Shift+R"` into canonical lowercase tokens.
pub fn canonical_shortcut_signature(raw: &str) -> String {
    let mut mods: Vec<&str> = Vec::new();
    let mut main_key = String::new();
    for part in raw.split('+').map(str::trim).filter(|s| !s.is_empty()) {
        match part.to_ascii_lowercase().as_str() {
            "ctrl" | "control" => {
                if !mods.contains(&"ctrl") {
                    mods.push("ctrl");
                }
            }
            "alt" | "option" => {
                if !mods.contains(&"alt") {
                    mods.push("alt");
                }
            }
            "shift" => {
                if !mods.contains(&"shift") {
                    mods.push("shift");
                }
            }
            "win" | "super" | "meta" | "cmd" | "command" => {
                if !mods.contains(&"win") {
                    mods.push("win");
                }
            }
            other => {
                main_key = other.to_string();
            }
        }
    }
    let mut ordered = Vec::new();
    for m in ["ctrl", "alt", "shift", "win"] {
        if mods.contains(&m) {
            ordered.push(m.to_string());
        }
    }
    if !main_key.is_empty() {
        ordered.push(main_key);
    }
    ordered.join("+")
}

/// Maps Windows Virtual-Key codes to clean display names for keystroke bubbles.
pub fn vk_to_key_name(vk: u32) -> Option<String> {
    match vk {
        0x30..=0x39 => Some((vk as u8 as char).to_string()),
        0x41..=0x5A => Some((vk as u8 as char).to_string()),
        0x70..=0x7B => Some(format!("F{}", vk - 0x6F)),
        0x08 => Some("Backspace".to_string()),
        0x09 => Some("Tab".to_string()),
        0x0D => Some("Enter".to_string()),
        0x1B => Some("Esc".to_string()),
        0x20 => Some("Space".to_string()),
        0x21 => Some("PageUp".to_string()),
        0x22 => Some("PageDown".to_string()),
        0x23 => Some("End".to_string()),
        0x24 => Some("Home".to_string()),
        0x25 => Some("Left".to_string()),
        0x26 => Some("Up".to_string()),
        0x27 => Some("Right".to_string()),
        0x28 => Some("Down".to_string()),
        0x2D => Some("Insert".to_string()),
        0x2E => Some("Delete".to_string()),
        0xBA => Some(";".to_string()),
        0xBB => Some("=".to_string()),
        0xBC => Some(",".to_string()),
        0xBD => Some("-".to_string()),
        0xBE => Some(".".to_string()),
        0xBF => Some("/".to_string()),
        0xC0 => Some("`".to_string()),
        0xDB => Some("[".to_string()),
        0xDC => Some("\\".to_string()),
        0xDD => Some("]".to_string()),
        0xDE => Some("'".to_string()),
        _ => None,
    }
}

pub fn is_modifier_vk(vk: u32) -> bool {
    matches!(
        vk,
        0x10 | 0x11 | 0x12 | 0xA0 | 0xA1 | 0xA2 | 0xA3 | 0xA4 | 0xA5 | 0x5B | 0x5C
    )
}

pub fn is_typing_vk(vk: u32) -> bool {
    matches!(vk, 0x30..=0x39 | 0x41..=0x5A | 0x20 | 0x08 | 0xBA..=0xC0 | 0xDB..=0xDE)
}

pub fn build_shortcut_combo(
    ctrl: bool,
    alt: bool,
    shift: bool,
    win: bool,
    vk: u32,
    ignored_signatures: &HashSet<String>,
) -> Option<(Vec<String>, String)> {
    if is_modifier_vk(vk) {
        return None;
    }
    // Require at least one non-Shift command modifier (Ctrl / Alt / Win) so normal uppercase typing is excluded.
    if !ctrl && !alt && !win {
        return None;
    }
    let key = vk_to_key_name(vk)?;
    let mut keys = Vec::new();
    if ctrl {
        keys.push("Ctrl".to_string());
    }
    if alt {
        keys.push("Alt".to_string());
    }
    if shift {
        keys.push("Shift".to_string());
    }
    if win {
        keys.push("Win".to_string());
    }
    keys.push(key);
    let display = keys.join(" + ");
    let sig = canonical_shortcut_signature(&display);
    if ignored_signatures.contains(&sig) {
        return None;
    }
    Some((keys, display))
}

#[cfg(target_os = "windows")]
mod win_hook {
    use super::*;
    use std::sync::OnceLock;
    use windows::Win32::Foundation::{LPARAM, LRESULT, POINT, WPARAM};
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, VK_CONTROL, VK_LCONTROL, VK_LMENU, VK_LSHIFT, VK_LWIN, VK_MENU,
        VK_RCONTROL, VK_RMENU, VK_RSHIFT, VK_RWIN, VK_SHIFT,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, DispatchMessageW, GetCursorPos, GetMessageW, PostThreadMessageW,
        SetWindowsHookExW, TranslateMessage, UnhookWindowsHookEx, KBDLLHOOKSTRUCT, LLKHF_INJECTED,
        LLMHF_INJECTED, MSG, MSLLHOOKSTRUCT, WH_KEYBOARD_LL, WH_MOUSE_LL, WM_KEYDOWN,
        WM_LBUTTONDOWN, WM_QUIT, WM_RBUTTONDOWN, WM_SYSKEYDOWN,
    };

    struct HookContext {
        sender: Sender<RawInputEvent>,
        paused: Arc<AtomicBool>,
        ignored_shortcuts: HashSet<String>,
        typed_chars: AtomicU32,
    }

    static ACTIVE_HOOK: OnceLock<Mutex<Option<Arc<HookContext>>>> = OnceLock::new();

    fn hook_slot() -> &'static Mutex<Option<Arc<HookContext>>> {
        ACTIVE_HOOK.get_or_init(|| Mutex::new(None))
    }

    fn key_down(vk: i32) -> bool {
        unsafe { (GetAsyncKeyState(vk) as u16 & 0x8000) != 0 }
    }

    fn cursor_pos() -> (i32, i32) {
        unsafe {
            let mut pt = POINT::default();
            if GetCursorPos(&mut pt).is_ok() {
                (pt.x, pt.y)
            } else {
                (0, 0)
            }
        }
    }

    unsafe extern "system" fn mouse_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0 {
            let msg = wparam.0 as u32;
            if msg == WM_LBUTTONDOWN || msg == WM_RBUTTONDOWN {
                let info = &*(lparam.0 as *const MSLLHOOKSTRUCT);
                if (info.flags & LLMHF_INJECTED) == 0 {
                    if let Ok(guard) = hook_slot().try_lock() {
                        if let Some(ctx) = guard.as_ref() {
                            if !ctx.paused.load(Ordering::Relaxed) {
                                ctx.typed_chars.store(0, Ordering::Relaxed);
                                let button = if msg == WM_RBUTTONDOWN {
                                    MouseButtonKind::Right
                                } else {
                                    MouseButtonKind::Left
                                };
                                let _ = ctx.sender.try_send(RawInputEvent::MouseClick {
                                    x: info.pt.x,
                                    y: info.pt.y,
                                    button,
                                    timestamp_ms: now_millis(),
                                });
                            }
                        }
                    }
                }
            }
        }
        CallNextHookEx(None, code, wparam, lparam)
    }

    unsafe extern "system" fn keyboard_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0 {
            let msg = wparam.0 as u32;
            if msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN {
                let info = &*(lparam.0 as *const KBDLLHOOKSTRUCT);
                if (info.flags.0 & LLKHF_INJECTED.0) == 0 {
                    if let Ok(guard) = hook_slot().try_lock() {
                        if let Some(ctx) = guard.as_ref() {
                            if !ctx.paused.load(Ordering::Relaxed) {
                                let vk = info.vkCode;
                                let ctrl = key_down(VK_CONTROL.0 as i32)
                                    || key_down(VK_LCONTROL.0 as i32)
                                    || key_down(VK_RCONTROL.0 as i32);
                                let alt = key_down(VK_MENU.0 as i32)
                                    || key_down(VK_LMENU.0 as i32)
                                    || key_down(VK_RMENU.0 as i32);
                                let shift = key_down(VK_SHIFT.0 as i32)
                                    || key_down(VK_LSHIFT.0 as i32)
                                    || key_down(VK_RSHIFT.0 as i32);
                                let win = key_down(VK_LWIN.0 as i32) || key_down(VK_RWIN.0 as i32);

                                if let Some((keys, display)) = build_shortcut_combo(
                                    ctrl,
                                    alt,
                                    shift,
                                    win,
                                    vk,
                                    &ctx.ignored_shortcuts,
                                ) {
                                    ctx.typed_chars.store(0, Ordering::Relaxed);
                                    let (cx, cy) = cursor_pos();
                                    let _ = ctx.sender.try_send(RawInputEvent::KeyCombo {
                                        keys,
                                        display,
                                        cursor_x: cx,
                                        cursor_y: cy,
                                        timestamp_ms: now_millis(),
                                    });
                                } else if vk == 0x0D && !ctrl && !alt && !win {
                                    // Enter pressed after user typed text/command.
                                    let count = ctx.typed_chars.swap(0, Ordering::Relaxed);
                                    if count > 0 {
                                        let (cx, cy) = cursor_pos();
                                        let _ =
                                            ctx.sender.try_send(RawInputEvent::EnterAfterTyping {
                                                cursor_x: cx,
                                                cursor_y: cy,
                                                timestamp_ms: now_millis(),
                                                key_count: count,
                                            });
                                    }
                                } else if vk == 0x09 && !ctrl && !alt && !win {
                                    // Tab pressed after typing moves focus out of an input field.
                                    let count = ctx.typed_chars.swap(0, Ordering::Relaxed);
                                    if count > 0 {
                                        let (cx, cy) = cursor_pos();
                                        let _ =
                                            ctx.sender.try_send(RawInputEvent::TabAfterTyping {
                                                cursor_x: cx,
                                                cursor_y: cy,
                                                timestamp_ms: now_millis(),
                                                key_count: count,
                                            });
                                    }
                                } else if !ctrl && !alt && !win && is_typing_vk(vk) {
                                    let count = ctx.typed_chars.fetch_add(1, Ordering::Relaxed) + 1;
                                    // Emit sparse, character-free typing heartbeats for input sessions & micro-frames.
                                    if count == 1 || count % 3 == 0 {
                                        let (cx, cy) = cursor_pos();
                                        let _ =
                                            ctx.sender.try_send(RawInputEvent::TypingActivity {
                                                cursor_x: cx,
                                                cursor_y: cy,
                                                timestamp_ms: now_millis(),
                                                key_count: count,
                                            });
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        CallNextHookEx(None, code, wparam, lparam)
    }

    pub struct InputHookHandle {
        thread_id: Arc<AtomicU32>,
        join: Option<JoinHandle<()>>,
    }

    impl InputHookHandle {
        pub fn start(
            sender: Sender<RawInputEvent>,
            paused: Arc<AtomicBool>,
            ignored_shortcuts: Vec<String>,
        ) -> Result<Self, String> {
            let ignored: HashSet<String> = ignored_shortcuts
                .into_iter()
                .map(|s| canonical_shortcut_signature(&s))
                .filter(|s| !s.is_empty())
                .collect();

            let ctx = Arc::new(HookContext {
                sender,
                paused,
                ignored_shortcuts: ignored,
                typed_chars: AtomicU32::new(0),
            });

            if let Ok(mut slot) = hook_slot().lock() {
                *slot = Some(ctx);
            }

            let thread_id = Arc::new(AtomicU32::new(0));
            let tid_clone = Arc::clone(&thread_id);
            let (ready_tx, ready_rx) = crossbeam_channel::bounded::<Result<(), String>>(1);

            let join = thread::Builder::new()
                .name("clickvideo-input-hook".to_string())
                .spawn(move || unsafe {
                    let tid = GetCurrentThreadId();
                    tid_clone.store(tid, Ordering::SeqCst);

                    let mouse_hook = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_proc), None, 0);
                    let kb_hook = SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_proc), None, 0);

                    match (mouse_hook, kb_hook) {
                        (Ok(mh), Ok(kh)) => {
                            let _ = ready_tx.send(Ok(()));
                            let mut msg = MSG::default();
                            while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                                let _ = TranslateMessage(&msg);
                                DispatchMessageW(&msg);
                            }
                            let _ = UnhookWindowsHookEx(mh);
                            let _ = UnhookWindowsHookEx(kh);
                        }
                        (m_res, k_res) => {
                            if let Ok(mh) = m_res {
                                let _ = UnhookWindowsHookEx(mh);
                            }
                            if let Ok(kh) = k_res {
                                let _ = UnhookWindowsHookEx(kh);
                            }
                            let _ = ready_tx
                                .send(Err("Failed to install Windows global input hooks".to_string()));
                        }
                    }

                    if let Ok(mut slot) = hook_slot().lock() {
                        *slot = None;
                    }
                })
                .map_err(|e| format!("Failed to spawn input hook thread: {e}"))?;

            match ready_rx.recv() {
                Ok(Ok(())) => Ok(Self {
                    thread_id,
                    join: Some(join),
                }),
                Ok(Err(err)) => {
                    let _ = join.join();
                    Err(err)
                }
                Err(_) => {
                    let _ = join.join();
                    Err("Input hook thread terminated unexpectedly".to_string())
                }
            }
        }

        pub fn stop(mut self) {
            let tid = self.thread_id.load(Ordering::SeqCst);
            if tid != 0 {
                unsafe {
                    let _ = PostThreadMessageW(tid, WM_QUIT, WPARAM(0), LPARAM(0));
                }
            }
            if let Some(handle) = self.join.take() {
                let _ = handle.join();
            }
            if let Ok(mut slot) = hook_slot().lock() {
                *slot = None;
            }
        }
    }

    impl Drop for InputHookHandle {
        fn drop(&mut self) {
            let tid = self.thread_id.load(Ordering::SeqCst);
            if tid != 0 {
                unsafe {
                    let _ = PostThreadMessageW(tid, WM_QUIT, WPARAM(0), LPARAM(0));
                }
            }
            if let Some(handle) = self.join.take() {
                let _ = handle.join();
            }
            if let Ok(mut slot) = hook_slot().lock() {
                *slot = None;
            }
        }
    }
}

#[cfg(target_os = "windows")]
pub use win_hook::InputHookHandle;

#[cfg(not(target_os = "windows"))]
pub struct InputHookHandle;

#[cfg(not(target_os = "windows"))]
impl InputHookHandle {
    pub fn start(
        _sender: Sender<RawInputEvent>,
        _paused: Arc<AtomicBool>,
        _ignored_shortcuts: Vec<String>,
    ) -> Result<Self, String> {
        Ok(Self)
    }

    pub fn stop(self) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_shortcut_normalizes_order_and_case() {
        assert_eq!(canonical_shortcut_signature("Shift+Alt+R"), "alt+shift+r");
        assert_eq!(canonical_shortcut_signature("Ctrl + Shift + P"), "ctrl+shift+p");
        assert_eq!(canonical_shortcut_signature("Win+R"), "win+r");
    }

    #[test]
    fn shortcut_builder_ignores_plain_typing_and_app_hotkeys() {
        let mut ignored = HashSet::new();
        ignored.insert(canonical_shortcut_signature("Alt+Shift+R"));

        // Plain Shift+A is typing, not a shortcut.
        assert!(build_shortcut_combo(false, false, true, false, 0x41, &ignored).is_none());
        // App's own toggle hotkey is ignored.
        assert!(build_shortcut_combo(false, true, true, false, 0x52, &ignored).is_none());
        // Lone Ctrl modifier is ignored.
        assert!(build_shortcut_combo(true, false, false, false, 0x11, &ignored).is_none());

        let (keys, display) =
            build_shortcut_combo(true, false, true, false, 0x50, &ignored).unwrap();
        assert_eq!(keys, vec!["Ctrl", "Shift", "P"]);
        assert_eq!(display, "Ctrl + Shift + P");
    }
}
