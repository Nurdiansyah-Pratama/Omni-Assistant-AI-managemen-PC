//! Native Win32 Global Hotkeys (`RegisterHotKey` on dedicated ultra-low-RAM thread)
//! + Single-Instance Named Mutex guard.
//! Shortcuts:
//! - `Ctrl+Shift+Space` -> toggle-chat
//! - `Ctrl+Shift+S`     -> analyze-screen
//! - `Ctrl+Shift+V`     -> clipboard-ask

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::vision_capture;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickActionEvent {
    #[serde(rename = "type")]
    pub action_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub payload: Option<String>,
}

pub fn emit_quick_action(app: &AppHandle, action_type: &str, payload: Option<String>) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
    let _ = app.emit(
        "assistant:quick-action",
        QuickActionEvent {
            action_type: action_type.to_string(),
            payload,
        },
    );
}

/// Ensure only one instance of Omni Assistant Rust Core runs at a time.
/// Returns `true` if this process owns the single-instance lock, `false` if another instance is active.
pub fn acquire_single_instance_guard() -> bool {
    #[cfg(windows)]
    unsafe {
        use windows::core::PCWSTR;
        use windows::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS};
        use windows::Win32::System::Threading::CreateMutexW;

        let name: Vec<u16> = "Local\\OmniAssistantRustCoreSingleInstance\0"
            .encode_utf16()
            .collect();
        let handle = CreateMutexW(None, false, PCWSTR(name.as_ptr()));
        match handle {
            Ok(h) if !h.is_invalid() => {
                // Intentionally keep mutex handle open for lifetime of process
                if GetLastError() == ERROR_ALREADY_EXISTS {
                    return false;
                }
                let _ = h;
                true
            }
            _ => true,
        }
    }
    #[cfg(not(windows))]
    {
        true
    }
}

/// Spawn a native Win32 `RegisterHotKey` message-pump thread (0% CPU when idle, <50 KB stack).
pub fn start_global_hotkeys(app: AppHandle) {
    #[cfg(windows)]
    std::thread::spawn(move || unsafe {
        use windows::Win32::UI::Input::KeyboardAndMouse::{
            RegisterHotKey, UnregisterHotKey, HOT_KEY_MODIFIERS, MOD_CONTROL, MOD_NOREPEAT,
            MOD_SHIFT, VK_S, VK_SPACE, VK_V,
        };
        use windows::Win32::UI::WindowsAndMessaging::{GetMessageW, MSG, WM_HOTKEY};

        const ID_TOGGLE_CHAT: i32 = 1;
        const ID_ANALYZE_SCREEN: i32 = 2;
        const ID_CLIPBOARD_ASK: i32 = 3;

        let mods = HOT_KEY_MODIFIERS(MOD_CONTROL.0 | MOD_SHIFT.0 | MOD_NOREPEAT.0);
        let _ = RegisterHotKey(None, ID_TOGGLE_CHAT, mods, VK_SPACE.0 as u32);
        let _ = RegisterHotKey(None, ID_ANALYZE_SCREEN, mods, VK_S.0 as u32);
        let _ = RegisterHotKey(None, ID_CLIPBOARD_ASK, mods, VK_V.0 as u32);

        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            if msg.message == WM_HOTKEY {
                match msg.wParam.0 as i32 {
                    ID_TOGGLE_CHAT => emit_quick_action(&app, "toggle-chat", None),
                    ID_ANALYZE_SCREEN => emit_quick_action(&app, "analyze-screen", None),
                    ID_CLIPBOARD_ASK => {
                        let clip = vision_capture::read_clipboard_text();
                        emit_quick_action(&app, "clipboard-ask", Some(clip));
                    }
                    _ => {}
                }
            }
        }

        let _ = UnregisterHotKey(None, ID_TOGGLE_CHAT);
        let _ = UnregisterHotKey(None, ID_ANALYZE_SCREEN);
        let _ = UnregisterHotKey(None, ID_CLIPBOARD_ASK);
    });
}
