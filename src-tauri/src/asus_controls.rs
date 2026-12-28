//! Native MyASUS + OLED Care + Input + Tru2Life + Keyboard Backlight Sleep + AI Studio Camera Controls.
//! Uses 100% legitimate, documented Windows Win32 APIs, ASUS ATKACPI, `AsusSplendid.exe` (Intel IGCL),
//! DriverStore OLED Care Screensaver, and AI Studio Camera `config.json`.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, RefreshKind, System};

use crate::asus_acpi;

static LAST_ASUS_TARGET_MODE_RUNNING: AtomicBool = AtomicBool::new(false);

const CUSTOMIZATION_INI: &str =
    r"C:\ProgramData\ASUS\ASUS System Control Interface\ASUSOptimization\Customization.ini";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MyAsusState {
    pub fn_lock: bool,
    pub touchpad_enabled: bool,
    pub kbd_backlight_sleep_mode: String, // "never" | "ac_and_battery" | "battery_only"
    pub kbd_backlight_timeout_minutes: u32, // 1, 3, 5, 10, 15, 30
    pub oled_pixel_refresh: bool,
    pub oled_pixel_shift: bool, // permanent hardware feature
    pub oled_taskbar_autohide: bool,
    pub oled_taskbar_transparency: bool,
    pub oled_flicker_free_dimming: u8, // 0..=100
    pub visual_mode: String,           // "default" | "vivid" | "manual" | "eyecare" | "ereading"
    pub color_gamut: String,           // "native" | "srgb" | "dcip3" | "displayp3"
    pub tru2life_enabled: bool,
    pub target_mode_enabled: bool,
    pub ai_camera_mode: String,        // "off" | "lighting" | "blur" | "motion_tracking"
    pub ai_noise_canceling_mic: String, // mirrored from MyASUS Customization.ini
    pub ai_noise_canceling_speaker: bool,
    pub mic_muted: bool,
    pub speaker_muted: bool,
    pub audio_input_device: String,
    pub audio_output_device: String,
}

impl Default for MyAsusState {
    fn default() -> Self {
        Self {
            fn_lock: false,
            touchpad_enabled: true,
            kbd_backlight_sleep_mode: "battery_only".to_string(),
            kbd_backlight_timeout_minutes: 5,
            oled_pixel_refresh: true,
            oled_pixel_shift: true,
            oled_taskbar_autohide: false,
            oled_taskbar_transparency: true,
            oled_flicker_free_dimming: 100,
            visual_mode: "default".to_string(),
            color_gamut: "native".to_string(),
            tru2life_enabled: true,
            target_mode_enabled: false,
            ai_camera_mode: "off".to_string(),
            ai_noise_canceling_mic: "single_presenter".to_string(),
            ai_noise_canceling_speaker: true,
            mic_muted: false,
            speaker_muted: false,
            audio_input_device: "Microphone Array (Intel Smart Sound)".to_string(),
            audio_output_device: "Speakers (Realtek(R) Audio)".to_string(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MyAsusPatch {
    pub fn_lock: Option<bool>,
    pub touchpad_enabled: Option<bool>,
    pub kbd_backlight_sleep_mode: Option<String>,
    pub kbd_backlight_timeout_minutes: Option<u32>,
    pub oled_pixel_refresh: Option<bool>,
    pub oled_taskbar_autohide: Option<bool>,
    pub oled_taskbar_transparency: Option<bool>,
    pub oled_flicker_free_dimming: Option<u8>,
    pub visual_mode: Option<String>,
    pub color_gamut: Option<String>,
    pub tru2life_enabled: Option<bool>,
    pub target_mode_enabled: Option<bool>,
    pub ai_camera_mode: Option<String>,
    pub mic_muted: Option<bool>,
    pub speaker_muted: Option<bool>,
    pub audio_input_device: Option<String>,
    pub audio_output_device: Option<String>,
}

/* ============================================================================
 * INI Reader (Read-only mirror of MyASUS Customization.ini)
 * ============================================================================ */

fn parse_ini(path: &str) -> HashMap<String, HashMap<String, String>> {
    let mut map: HashMap<String, HashMap<String, String>> = HashMap::new();
    let Ok(raw) = fs::read_to_string(path) else {
        return map;
    };
    let mut section = String::new();
    for line in raw.lines() {
        let t = line.trim();
        if t.is_empty() || t.starts_with(';') || t.starts_with('#') {
            continue;
        }
        if t.starts_with('[') && t.ends_with(']') {
            section = t[1..t.len() - 1].trim().to_ascii_lowercase();
            map.entry(section.clone()).or_default();
        } else if let Some((k, v)) = t.split_once('=') {
            map.entry(section.clone())
                .or_default()
                .insert(k.trim().to_ascii_lowercase(), v.trim().trim_matches('"').to_string());
        }
    }
    map
}

fn ini_val(ini: &HashMap<String, HashMap<String, String>>, sec: &str, key: &str) -> Option<String> {
    ini.get(&sec.to_ascii_lowercase())
        .and_then(|s| s.get(&key.to_ascii_lowercase()))
        .cloned()
}

/* ============================================================================
 * Native Windows Registry & Win32 API Helpers
 * ============================================================================ */

#[cfg(windows)]
fn reg_get_hkcu_dword(subkey: &str, name: &str) -> Option<u32> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ, REG_VALUE_TYPE,
    };
    let sub_w: Vec<u16> = subkey.encode_utf16().chain(Some(0)).collect();
    let name_w: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(HKEY_CURRENT_USER, PCWSTR(sub_w.as_ptr()), Some(0), KEY_READ, &mut hkey).is_err() {
            return None;
        }
        let mut val = 0u32;
        let mut size = std::mem::size_of::<u32>() as u32;
        let mut typ = REG_VALUE_TYPE::default();
        let ok = RegQueryValueExW(
            hkey,
            PCWSTR(name_w.as_ptr()),
            None,
            Some(&mut typ),
            Some(&mut val as *mut u32 as *mut u8),
            Some(&mut size),
        )
        .is_ok();
        let _ = RegCloseKey(hkey);
        ok.then_some(val)
    }
}

#[cfg(not(windows))]
fn reg_get_hkcu_dword(_subkey: &str, _name: &str) -> Option<u32> {
    None
}

#[cfg(windows)]
fn reg_set_hkcu_dword(subkey: &str, name: &str, val: u32) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_WRITE,
        REG_DWORD, REG_OPTION_NON_VOLATILE,
    };
    let sub_w: Vec<u16> = subkey.encode_utf16().chain(Some(0)).collect();
    let name_w: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
    unsafe {
        let mut hkey = HKEY::default();
        RegCreateKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(sub_w.as_ptr()),
            Some(0),
            PCWSTR::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_WRITE,
            None,
            &mut hkey,
            None,
        )
        .ok()
        .map_err(|e| format!("Gagal membuka registry {subkey}: {e}"))?;

        let bytes = val.to_le_bytes();
        let res = RegSetValueExW(hkey, PCWSTR(name_w.as_ptr()), Some(0), REG_DWORD, Some(&bytes));
        let _ = RegCloseKey(hkey);
        res.ok().map_err(|e| format!("Gagal menulis registry {name}: {e}"))
    }
}

#[cfg(not(windows))]
fn reg_set_hkcu_dword(_subkey: &str, _name: &str, _val: u32) -> Result<(), String> {
    Err("Hanya didukung di Windows.".to_string())
}

#[cfg(windows)]
fn reg_get_hkcu_string(subkey: &str, name: &str) -> Option<String> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ, REG_VALUE_TYPE,
    };
    let sub_w: Vec<u16> = subkey.encode_utf16().chain(Some(0)).collect();
    let name_w: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(HKEY_CURRENT_USER, PCWSTR(sub_w.as_ptr()), Some(0), KEY_READ, &mut hkey).is_err() {
            return None;
        }
        let mut buf = [0u16; 512];
        let mut size = (buf.len() * 2) as u32;
        let mut typ = REG_VALUE_TYPE::default();
        let ok = RegQueryValueExW(
            hkey,
            PCWSTR(name_w.as_ptr()),
            None,
            Some(&mut typ),
            Some(buf.as_mut_ptr() as *mut u8),
            Some(&mut size),
        )
        .is_ok();
        let _ = RegCloseKey(hkey);
        if !ok {
            return None;
        }
        let len = (size as usize / 2).min(buf.len());
        let s = String::from_utf16_lossy(&buf[..len])
            .trim_end_matches('\0')
            .to_string();
        Some(s)
    }
}

#[cfg(not(windows))]
fn reg_get_hkcu_string(_subkey: &str, _name: &str) -> Option<String> {
    None
}

#[cfg(windows)]
fn reg_set_hkcu_string(subkey: &str, name: &str, val: &str) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_WRITE,
        REG_OPTION_NON_VOLATILE, REG_SZ,
    };
    let sub_w: Vec<u16> = subkey.encode_utf16().chain(Some(0)).collect();
    let name_w: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
    let val_w: Vec<u16> = val.encode_utf16().chain(Some(0)).collect();
    let bytes: &[u8] = unsafe {
        std::slice::from_raw_parts(val_w.as_ptr() as *const u8, val_w.len() * 2)
    };
    unsafe {
        let mut hkey = HKEY::default();
        RegCreateKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(sub_w.as_ptr()),
            Some(0),
            PCWSTR::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_WRITE,
            None,
            &mut hkey,
            None,
        )
        .ok()
        .map_err(|e| format!("Gagal membuka registry {subkey}: {e}"))?;

        let res = RegSetValueExW(hkey, PCWSTR(name_w.as_ptr()), Some(0), REG_SZ, Some(bytes));
        let _ = RegCloseKey(hkey);
        res.ok().map_err(|e| format!("Gagal menulis registry {name}: {e}"))
    }
}

#[cfg(not(windows))]
fn reg_set_hkcu_string(_subkey: &str, _name: &str, _val: &str) -> Result<(), String> {
    Err("Hanya didukung di Windows.".to_string())
}

/* ============================================================================
 * 1. Touchpad (Precision Touchpad Lock / Unlock)
 * ============================================================================ */

pub fn read_touchpad_enabled() -> bool {
    reg_get_hkcu_dword(
        r"SOFTWARE\Microsoft\Windows\CurrentVersion\PrecisionTouchPad\Status",
        "Enabled",
    )
    .map(|v| v != 0)
    .unwrap_or(true)
}

pub fn set_touchpad_enabled(desired: bool) -> Result<bool, String> {
    let current = read_touchpad_enabled();
    if current == desired {
        return Ok(current);
    }
    #[cfg(windows)]
    {
        // Standard Windows Precision Touchpad toggle hotkey: Win + Ctrl + F24 (same as G-Helper on VivoBook)
        use windows::Win32::UI::Input::KeyboardAndMouse::{
            SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VIRTUAL_KEY,
            VK_F24, VK_LCONTROL, VK_LWIN,
        };
        let make_key = |vk: VIRTUAL_KEY, up: bool| INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: vk,
                    wScan: 0,
                    dwFlags: if up { KEYEVENTF_KEYUP } else { Default::default() },
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        };
        let inputs = [
            make_key(VK_LWIN, false),
            make_key(VK_LCONTROL, false),
            make_key(VK_F24, false),
            make_key(VK_F24, true),
            make_key(VK_LCONTROL, true),
            make_key(VK_LWIN, true),
        ];
        unsafe {
            SendInput(&inputs, std::mem::size_of::<INPUT>() as i32);
        }
        std::thread::sleep(std::time::Duration::from_millis(160));
    }
    Ok(read_touchpad_enabled())
}

/* ============================================================================
 * 2. OLED Care: Taskbar Auto-Hide, Taskbar Transparency & Pixel Refresh
 * ============================================================================ */

pub fn read_taskbar_autohide() -> bool {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::UI::Shell::{SHAppBarMessage, ABM_GETSTATE, ABS_AUTOHIDE, APPBARDATA};
        let mut abd = APPBARDATA {
            cbSize: std::mem::size_of::<APPBARDATA>() as u32,
            ..Default::default()
        };
        let state = SHAppBarMessage(ABM_GETSTATE, &mut abd);
        (state & (ABS_AUTOHIDE as usize)) != 0
    }
    #[cfg(not(windows))]
    {
        false
    }
}

pub fn set_taskbar_autohide(enable: bool) -> Result<(), String> {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::Foundation::LPARAM;
        use windows::Win32::UI::Shell::{SHAppBarMessage, ABM_SETSTATE, ABS_AUTOHIDE, APPBARDATA};
        let mut abd = APPBARDATA {
            cbSize: std::mem::size_of::<APPBARDATA>() as u32,
            lParam: LPARAM(if enable { ABS_AUTOHIDE as isize } else { 0 }),
            ..Default::default()
        };
        SHAppBarMessage(ABM_SETSTATE, &mut abd);
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = enable;
        Err("Hanya didukung di Windows.".to_string())
    }
}

pub fn read_taskbar_transparency() -> bool {
    reg_get_hkcu_dword(
        r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
        "EnableTransparency",
    )
    .map(|v| v != 0)
    .unwrap_or(true)
}

pub fn set_taskbar_transparency(enable: bool) -> Result<(), String> {
    reg_set_hkcu_dword(
        r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
        "EnableTransparency",
        if enable { 1 } else { 0 },
    )?;
    #[cfg(windows)]
    unsafe {
        use windows::Win32::Foundation::{LPARAM, WPARAM};
        use windows::Win32::UI::WindowsAndMessaging::{
            SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE,
        };
        let param: Vec<u16> = "ImmersiveColorSet\0".encode_utf16().collect();
        let mut res = 0usize;
        let _ = SendMessageTimeoutW(
            HWND_BROADCAST,
            WM_SETTINGCHANGE,
            WPARAM(0),
            LPARAM(param.as_ptr() as isize),
            SMTO_ABORTIFHUNG,
            500,
            Some(&mut res),
        );
    }
    Ok(())
}

/// Picks the newest matching file in a DriverStore-like repository directory
/// (sorted by newest modified time of the file or its driver package directory)
/// so driver updates like ASUS System Control Interface v3 3.1.75.0 are always used.
pub fn find_newest_driverstore_file_in(
    repo: &Path,
    dir_prefix: &str,
    relative_file: &Path,
) -> Option<PathBuf> {
    let entries = fs::read_dir(repo).ok()?;
    let prefix_low = dir_prefix.to_ascii_lowercase();
    let mut best: Option<(SystemTime, PathBuf)> = None;

    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        if !name.starts_with(&prefix_low) {
            continue;
        }
        let candidate = entry.path().join(relative_file);
        if !candidate.exists() {
            continue;
        }
        let file_mtime = fs::metadata(&candidate)
            .and_then(|m| m.modified())
            .unwrap_or(SystemTime::UNIX_EPOCH);
        let dir_mtime = entry
            .metadata()
            .and_then(|m| m.modified())
            .unwrap_or(SystemTime::UNIX_EPOCH);
        let newest_ts = file_mtime.max(dir_mtime);

        match &best {
            Some((best_ts, _)) if newest_ts <= *best_ts => {}
            _ => best = Some((newest_ts, candidate)),
        }
    }

    best.map(|(_, path)| path)
}

pub fn find_oled_screensaver_scr() -> Option<PathBuf> {
    let repo = Path::new(r"C:\Windows\System32\DriverStore\FileRepository");
    if let Some(found) =
        find_newest_driverstore_file_in(repo, "asusoledcare.inf_", Path::new("OLED Care Screensaver.scr"))
    {
        return Some(found);
    }
    let fallback = PathBuf::from(r"C:\Windows\System32\Mystify.scr");
    fallback.exists().then_some(fallback)
}

pub fn read_oled_pixel_refresh() -> bool {
    let active = reg_get_hkcu_string(r"Control Panel\Desktop", "ScreenSaveActive")
        .map(|s| s.trim() == "1")
        .unwrap_or(false);
    let scr = reg_get_hkcu_string(r"Control Panel\Desktop", "SCRNSAVE.EXE").unwrap_or_default();
    if active && !scr.trim().is_empty() {
        return true;
    }
    // Fallback to Customization.ini when ASUS Optimization manages OLED Care timer
    let ini = parse_ini(CUSTOMIZATION_INI);
    ini_val(&ini, "ASUSOLEDCare", "value")
        .map(|v| v == "1")
        .unwrap_or(active)
}

pub fn set_oled_pixel_refresh(enable: bool) -> Result<(), String> {
    if enable {
        if let Some(scr) = find_oled_screensaver_scr() {
            let _ = reg_set_hkcu_string(
                r"Control Panel\Desktop",
                "SCRNSAVE.EXE",
                &scr.to_string_lossy(),
            );
        }
        let _ = reg_set_hkcu_string(r"Control Panel\Desktop", "ScreenSaveActive", "1");
        let _ = reg_set_hkcu_string(r"Control Panel\Desktop", "ScreenSaveTimeOut", "1800");
    } else {
        let _ = reg_set_hkcu_string(r"Control Panel\Desktop", "ScreenSaveActive", "0");
    }

    #[cfg(windows)]
    unsafe {
        use windows::Win32::UI::WindowsAndMessaging::{
            SystemParametersInfoW, SPIF_SENDCHANGE, SPIF_UPDATEINIFILE, SPI_SETSCREENSAVEACTIVE,
            SPI_SETSCREENSAVETIMEOUT,
        };
        let _ = SystemParametersInfoW(
            SPI_SETSCREENSAVEACTIVE,
            if enable { 1 } else { 0 },
            None,
            SPIF_UPDATEINIFILE | SPIF_SENDCHANGE,
        );
        if enable {
            let _ = SystemParametersInfoW(
                SPI_SETSCREENSAVETIMEOUT,
                1800,
                None,
                SPIF_UPDATEINIFILE | SPIF_SENDCHANGE,
            );
        }
    }
    Ok(())
}

/* ============================================================================
 * 3. AsusSplendid.exe Native Bridge (Tru2Life, Flicker-Free Dimming, Visual Mode, Gamut)
 * ============================================================================ */

pub fn find_asus_splendid_exe() -> Option<PathBuf> {
    let repo = Path::new(r"C:\Windows\System32\DriverStore\FileRepository");
    find_newest_driverstore_file_in(
        repo,
        "asussci2.inf_",
        &Path::new("ASUSOptimization").join("AsusSplendid.exe"),
    )
}

fn run_splendid_args(args: &[&str]) -> Result<(), String> {
    let exe = find_asus_splendid_exe()
        .ok_or_else(|| "AsusSplendid.exe tidak ditemukan di DriverStore ASUS.".to_string())?;
    let mut cmd = Command::new(&exe);
    cmd.args(args);
    if let Some(dir) = exe.parent() {
        cmd.current_dir(dir);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let out = cmd
        .output()
        .map_err(|e| format!("Gagal menjalankan AsusSplendid.exe: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(format!("AsusSplendid.exe gagal (kode {:?}).", out.status.code()))
    }
}

/// Verified Intel IGCL Tru2Life toggle: `AsusSplendid.exe 3 0` (ON), `AsusSplendid.exe 4 0` (OFF).
pub fn set_tru2life_enabled(enable: bool) -> Result<(), String> {
    let cmd = if enable { "3" } else { "4" };
    run_splendid_args(&[cmd, "0"])
}

/// OLED Flicker-Free Dimming (0..=100 -> Splendid DimmingVivo command 9, level 40..=100).
pub fn set_oled_flicker_free_dimming(percent: u8) -> Result<(), String> {
    let clamped = percent.min(100);
    let level = (40.0 + (clamped as f64) * 0.6).round() as u32;
    let level_str = level.to_string();
    run_splendid_args(&["9", "0", &level_str])
}

pub fn set_visual_mode(mode: &str) -> Result<(), String> {
    let norm = mode.trim().to_ascii_lowercase();
    match norm.as_str() {
        "vivid" => run_splendid_args(&["2", "0"]),
        "manual" => run_splendid_args(&["6", "0", "50"]),
        "eyecare" => run_splendid_args(&["7", "0", "2"]),
        "ereading" | "e-reading" => run_splendid_args(&["210", "0", "2", "50"]),
        _ => run_splendid_args(&["1", "0"]), // default / VivoNormal
    }
}

pub fn set_color_gamut(gamut: &str) -> Result<(), String> {
    let code = match gamut.trim().to_ascii_lowercase().as_str() {
        "srgb" => "1",
        "dcip3" | "dci-p3" => "3",
        "displayp3" | "display-p3" => "4",
        _ => "0", // native
    };
    run_splendid_args(&["200", "0", code])
}

/* ============================================================================
 * 4. AI Studio Camera Config Sync (Lighting / Background Blur / Motion Tracking)
 * ============================================================================ */

pub fn find_ai_studio_camera_config() -> Option<PathBuf> {
    let exe = asus_acpi::find_ai_studio_camera_exe()?;
    let cfg = exe.parent()?.join("config.json");
    Some(cfg)
}

pub fn read_ai_camera_mode() -> String {
    let Some(cfg_path) = find_ai_studio_camera_config() else {
        return "off".to_string();
    };
    let Ok(raw) = fs::read_to_string(cfg_path) else {
        return "off".to_string();
    };
    let Ok(v) = serde_json::from_str::<Value>(&raw) else {
        return "off".to_string();
    };
    if v.get("bg_mode").and_then(|x| x.as_str()) == Some("blur") {
        "blur".to_string()
    } else if v.get("portrait_light").and_then(|x| x.as_bool()) == Some(true) {
        "lighting".to_string()
    } else if v.get("auto_frame").and_then(|x| x.as_bool()) == Some(true) {
        "motion_tracking".to_string()
    } else {
        "off".to_string()
    }
}

pub fn set_ai_camera_mode(mode: &str) -> Result<String, String> {
    let norm = match mode.trim().to_ascii_lowercase().as_str() {
        "lighting" | "lighting_optimization" | "light" => "lighting",
        "blur" | "background_blur" | "background_blurring" => "blur",
        "motion" | "motion_tracking" | "auto_frame" | "tracking" => "motion_tracking",
        _ => "off",
    };

    if let Some(cfg_path) = find_ai_studio_camera_config() {
        if let Ok(raw) = fs::read_to_string(&cfg_path) {
            if let Ok(Value::Object(mut map)) = serde_json::from_str::<Value>(&raw) {
                match norm {
                    "lighting" => {
                        map.insert("portrait_light".to_string(), Value::Bool(true));
                        map.insert("light_strength".to_string(), Value::from(0.55));
                        map.insert("bg_mode".to_string(), Value::from("none"));
                        map.insert("auto_frame".to_string(), Value::Bool(false));
                    }
                    "blur" => {
                        map.insert("bg_mode".to_string(), Value::from("blur"));
                        map.insert("portrait_light".to_string(), Value::Bool(false));
                        map.insert("auto_frame".to_string(), Value::Bool(false));
                    }
                    "motion_tracking" => {
                        map.insert("auto_frame".to_string(), Value::Bool(true));
                        map.insert("bg_mode".to_string(), Value::from("none"));
                        map.insert("portrait_light".to_string(), Value::Bool(false));
                    }
                    _ => {
                        map.insert("auto_frame".to_string(), Value::Bool(false));
                        map.insert("bg_mode".to_string(), Value::from("none"));
                        map.insert("portrait_light".to_string(), Value::Bool(false));
                    }
                }
                if let Ok(out) = serde_json::to_string_pretty(&Value::Object(map)) {
                    let _ = fs::write(&cfg_path, out);
                }
            }
        }
    }
    Ok(norm.to_string())
}

/* ============================================================================
 * 5. Keyboard Backlight Sleep Mode <-> G-Helper config.json Mapping
 * ============================================================================ */

pub fn kbd_sleep_to_ghelper_seconds(mode: &str, timeout_minutes: u32) -> (i64, i64) {
    let secs = (timeout_minutes.clamp(1, 60) as i64) * 60;
    match mode.trim().to_ascii_lowercase().as_str() {
        "never" | "do_nothing" | "always_on" => (0, 0),
        "ac_and_battery" | "both" => (secs, secs),
        _ => (secs, 0), // "battery_only"
    }
}

pub fn ghelper_seconds_to_kbd_sleep(bat_secs: i64, ac_secs: i64) -> (String, u32) {
    if bat_secs <= 0 && ac_secs <= 0 {
        ("never".to_string(), 5)
    } else if ac_secs > 0 {
        let mins = ((ac_secs.max(bat_secs) + 59) / 60).clamp(1, 60) as u32;
        ("ac_and_battery".to_string(), mins)
    } else {
        let mins = ((bat_secs + 59) / 60).clamp(1, 60) as u32;
        ("battery_only".to_string(), mins)
    }
}

pub fn sync_kbd_sleep_to_ghelper_config(mode: &str, timeout_minutes: u32) {
    let path = asus_acpi::ghelper_config_path();
    let Ok(raw) = fs::read_to_string(&path) else {
        return;
    };
    let Ok(Value::Object(mut map)) = serde_json::from_str::<Value>(&raw) else {
        return;
    };
    let (bat_s, ac_s) = kbd_sleep_to_ghelper_seconds(mode, timeout_minutes);
    map.insert("keyboard_timeout".to_string(), Value::from(bat_s));
    map.insert("keyboard_ac_timeout".to_string(), Value::from(ac_s));
    if let Ok(out) = serde_json::to_string_pretty(&Value::Object(map)) {
        let _ = fs::write(&path, out);
    }
}

/* ============================================================================
 * 5.5. Native Windows Core Audio (WASAPI) Mic & Speaker Mute Control
 * ============================================================================ */

#[cfg(windows)]
fn run_wasapi_on_mta_thread<T, F>(is_capture: bool, f: F) -> Option<T>
where
    T: Send + 'static,
    F: FnOnce(&windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume) -> Option<T>
        + Send
        + 'static,
{
    std::thread::spawn(move || {
        use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
        use windows::Win32::Media::Audio::{
            eCapture, eMultimedia, eRender, IMMDeviceEnumerator, MMDeviceEnumerator,
        };
        use windows::Win32::System::Com::{
            CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED,
        };

        unsafe {
            let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
            let need_uninit = hr.is_ok();
            let result = (|| -> Option<T> {
                let enumerator: IMMDeviceEnumerator =
                    CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
                let flow = if is_capture { eCapture } else { eRender };
                let device = enumerator.GetDefaultAudioEndpoint(flow, eMultimedia).ok()?;
                let vol: IAudioEndpointVolume = device.Activate(CLSCTX_ALL, None).ok()?;
                f(&vol)
            })();
            if need_uninit {
                CoUninitialize();
            }
            result
        }
    })
    .join()
    .ok()
    .flatten()
}

pub fn read_audio_muted(is_capture: bool) -> Option<bool> {
    #[cfg(windows)]
    {
        run_wasapi_on_mta_thread(is_capture, |vol| unsafe {
            vol.GetMute().ok().map(|b| b.as_bool())
        })
    }
    #[cfg(not(windows))]
    {
        let _ = is_capture;
        None
    }
}

pub fn set_audio_muted(is_capture: bool, mute: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        let ok = run_wasapi_on_mta_thread(is_capture, move |vol| unsafe {
            vol.SetMute(mute, std::ptr::null()).ok().map(|_| ())
        });
        if ok.is_some() {
            Ok(())
        } else {
            Err("Gagal mengakses perangkat audio default Windows.".to_string())
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (is_capture, mute);
        Err("Hanya didukung di Windows.".to_string())
    }
}

/* ============================================================================
 * 6. Snapshot Builder (Reads live Windows + ATKACPI + G-Helper + Customization.ini)
 * ============================================================================ */

pub fn is_asus_target_mode_running() -> bool {
    let mut sys = System::new_with_specifics(
        RefreshKind::nothing().with_processes(ProcessRefreshKind::nothing()),
    );
    sys.refresh_processes(ProcessesToUpdate::All, true);
    sys.processes().values().any(|proc| {
        let raw = proc.name().to_string_lossy();
        let clean = raw
            .strip_suffix(".exe")
            .or_else(|| raw.strip_suffix(".EXE"))
            .unwrap_or(&raw);
        clean.eq_ignore_ascii_case("asustargetmode")
    })
}

pub fn parse_ai_noise_canceling_mic(val: &str, version: Option<&str>) -> &'static str {
    let v = val.trim();
    if version.map(|s| s.trim()) == Some("4") {
        return match v {
            "0" => "off",
            "1" | "3" => "basic",
            "2" | "5" | "6" | "8" => "multi_presenter",
            "7" => "single_presenter",
            _ => "single_presenter",
        };
    }
    match v {
        "0" => "off",
        "1" => "single_presenter",
        "2" => "multi_presenter",
        "3" => "basic",
        _ => "single_presenter",
    }
}

pub fn snapshot_myasus_state(prev: &MyAsusState) -> MyAsusState {
    snapshot_myasus_state_with_target(prev, None)
}

pub fn snapshot_myasus_state_with_target(
    prev: &MyAsusState,
    asus_target_running: Option<bool>,
) -> MyAsusState {
    let mut st = prev.clone();
    let ini = parse_ini(CUSTOMIZATION_INI);

    if let Some(fnl) = asus_acpi::read_acpi_fn_lock() {
        st.fn_lock = fnl;
    }
    st.touchpad_enabled = read_touchpad_enabled();
    st.oled_taskbar_autohide = read_taskbar_autohide();
    st.oled_taskbar_transparency = read_taskbar_transparency();
    st.oled_pixel_refresh = read_oled_pixel_refresh();
    st.oled_pixel_shift = true;
    st.ai_camera_mode = read_ai_camera_mode();

    let target_running = asus_target_running.unwrap_or_else(is_asus_target_mode_running);
    let was_target_running = LAST_ASUS_TARGET_MODE_RUNNING.swap(target_running, Ordering::Relaxed);
    if target_running {
        st.target_mode_enabled = true;
    } else if was_target_running {
        st.target_mode_enabled = false;
    }

    if let Some(m) = read_audio_muted(true) {
        st.mic_muted = m;
    }
    if let Some(m) = read_audio_muted(false) {
        st.speaker_muted = m;
    }

    // Mirror proprietary Realtek/ASUS Noise-Canceling state from Customization.ini (v3 & MyASUS v4)
    if let Some(v) = ini_val(&ini, "AINoiseCancelingMicrophone", "value") {
        let ver = ini_val(&ini, "AINoiseCancelingMicrophone", "version");
        st.ai_noise_canceling_mic =
            parse_ai_noise_canceling_mic(&v, ver.as_deref()).to_string();
    }
    if let Some(v) = ini_val(&ini, "AINoiseCancelingSpeaker", "value") {
        st.ai_noise_canceling_speaker = v != "0";
    }

    // Read G-Helper config values if present for visual / dimming / kbd timeout
    if let Ok(raw) = fs::read_to_string(asus_acpi::ghelper_config_path()) {
        if let Ok(cfg) = serde_json::from_str::<Value>(&raw) {
            if let Some(b) = cfg.get("brightness").and_then(|v| v.as_u64()) {
                st.oled_flicker_free_dimming = (b as u8).min(100);
            }
            if let Some(vis) = cfg.get("visual").and_then(|v| v.as_i64()) {
                st.visual_mode = match vis {
                    2 | 13 => "vivid",
                    6 => "manual",
                    7 | 17 => "eyecare",
                    210 | 212 => "ereading",
                    _ => "default",
                }
                .to_string();
            }
            if let Some(gamut) = cfg.get("gamut").and_then(|v| v.as_i64()) {
                st.color_gamut = match gamut {
                    1 | 51 => "srgb",
                    3 | 53 => "dcip3",
                    4 | 54 => "displayp3",
                    _ => "native",
                }
                .to_string();
            }
            let bat_t = cfg.get("keyboard_timeout").and_then(|v| v.as_i64());
            let ac_t = cfg.get("keyboard_ac_timeout").and_then(|v| v.as_i64());
            if bat_t.is_some() || ac_t.is_some() {
                let (m, mins) = ghelper_seconds_to_kbd_sleep(bat_t.unwrap_or(0), ac_t.unwrap_or(0));
                st.kbd_backlight_sleep_mode = m;
                st.kbd_backlight_timeout_minutes = mins;
            }
        }
    }

    st
}

pub fn apply_myasus_patch(
    state: &mut MyAsusState,
    patch: &MyAsusPatch,
    from_ghelper: bool,
) -> Vec<String> {
    let mut actions = Vec::new();

    if let Some(locked) = patch.fn_lock {
        if !from_ghelper {
            let _ = asus_acpi::set_acpi_fn_lock(locked);
        }
        state.fn_lock = locked;
        actions.push(format!(
            "Fn Key → {}",
            if locked { "Locked Fn (Hotkeys)" } else { "Normal Fn (F1–F12)" }
        ));
    }

    if let Some(enabled) = patch.touchpad_enabled {
        if !from_ghelper {
            if let Ok(actual) = set_touchpad_enabled(enabled) {
                state.touchpad_enabled = actual;
            } else {
                state.touchpad_enabled = enabled;
            }
        } else {
            state.touchpad_enabled = enabled;
        }
        actions.push(format!(
            "Touchpad → {}",
            if state.touchpad_enabled { "Unlock (Aktif)" } else { "Lock (Nonaktif)" }
        ));
    }

    if patch.kbd_backlight_sleep_mode.is_some() || patch.kbd_backlight_timeout_minutes.is_some() {
        let mode = patch
            .kbd_backlight_sleep_mode
            .clone()
            .unwrap_or_else(|| state.kbd_backlight_sleep_mode.clone());
        let mins = patch
            .kbd_backlight_timeout_minutes
            .unwrap_or(state.kbd_backlight_timeout_minutes)
            .clamp(1, 60);
        state.kbd_backlight_sleep_mode = mode.clone();
        state.kbd_backlight_timeout_minutes = mins;
        if !from_ghelper {
            sync_kbd_sleep_to_ghelper_config(&mode, mins);
        }
        let label = match mode.as_str() {
            "never" => "Selalu Nyala (Do Nothing)".to_string(),
            "ac_and_battery" => format!("Baterai & AC ({mins} mnt)"),
            _ => format!("Baterai Saja ({mins} mnt)"),
        };
        actions.push(format!("Keyboard Backlight Sleep → {label}"));
    }

    if let Some(enable) = patch.oled_pixel_refresh {
        if !from_ghelper {
            let _ = set_oled_pixel_refresh(enable);
        }
        state.oled_pixel_refresh = enable;
        actions.push(format!("OLED Pixel Refresh → {}", if enable { "ON (30 mnt)" } else { "OFF" }));
    }

    if let Some(enable) = patch.oled_taskbar_autohide {
        if !from_ghelper {
            let _ = set_taskbar_autohide(enable);
        }
        state.oled_taskbar_autohide = enable;
        actions.push(format!("Auto-hide Taskbar → {}", if enable { "ON" } else { "OFF" }));
    }

    if let Some(enable) = patch.oled_taskbar_transparency {
        if !from_ghelper {
            let _ = set_taskbar_transparency(enable);
        }
        state.oled_taskbar_transparency = enable;
        actions.push(format!("Transparansi Taskbar → {}", if enable { "ON" } else { "OFF" }));
    }

    if let Some(pct) = patch.oled_flicker_free_dimming {
        let clamped = pct.min(100);
        if !from_ghelper {
            let _ = set_oled_flicker_free_dimming(clamped);
        }
        state.oled_flicker_free_dimming = clamped;
        actions.push(format!("OLED Flicker-Free Dimming → {clamped}%"));
    }

    if let Some(ref vm) = patch.visual_mode {
        let norm = vm.trim().to_ascii_lowercase();
        if !from_ghelper {
            let _ = set_visual_mode(&norm);
        }
        state.visual_mode = norm.clone();
        actions.push(format!("Visual Mode → {norm}"));
    }

    if let Some(ref gamut) = patch.color_gamut {
        let norm = gamut.trim().to_ascii_lowercase();
        if !from_ghelper {
            let _ = set_color_gamut(&norm);
        }
        state.color_gamut = norm.clone();
        actions.push(format!("Color Gamut → {norm}"));
    }

    if let Some(enable) = patch.tru2life_enabled {
        if !from_ghelper {
            let _ = set_tru2life_enabled(enable);
        }
        state.tru2life_enabled = enable;
        actions.push(format!("Tru2Life Video Enhancement → {}", if enable { "ON" } else { "OFF" }));
    }

    if let Some(enable) = patch.target_mode_enabled {
        state.target_mode_enabled = enable;
        actions.push(format!("Target Mode → {}", if enable { "ON" } else { "OFF" }));
    }

    if let Some(ref cam) = patch.ai_camera_mode {
        if let Ok(norm) = set_ai_camera_mode(cam) {
            state.ai_camera_mode = norm.clone();
            actions.push(format!("AI Studio Camera Efek → {norm}"));
        }
    }

    if let Some(m) = patch.mic_muted {
        if !from_ghelper {
            let _ = set_audio_muted(true, m);
        }
        state.mic_muted = m;
        actions.push(format!("Mikrofon → {}", if m { "Mute" } else { "Aktif" }));
    }
    if let Some(m) = patch.speaker_muted {
        if !from_ghelper {
            let _ = set_audio_muted(false, m);
        }
        state.speaker_muted = m;
        actions.push(format!("Speaker → {}", if m { "Mute" } else { "Aktif" }));
    }
    if let Some(ref dev) = patch.audio_input_device {
        if !dev.trim().is_empty() {
            state.audio_input_device = dev.trim().to_string();
        }
    }
    if let Some(ref dev) = patch.audio_output_device {
        if !dev.trim().is_empty() {
            state.audio_output_device = dev.trim().to_string();
        }
    }

    actions
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verify_driverstore_picks_newest_folder() {
        let base = std::env::temp_dir().join(format!(
            "omni_driverstore_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base);
        let old_dir = base.join("asussci2.inf_amd64_01a_old").join("ASUSOptimization");
        let new_dir = base.join("asussci2.inf_amd64_9dc_new").join("ASUSOptimization");
        fs::create_dir_all(&old_dir).unwrap();
        fs::write(old_dir.join("AsusSplendid.exe"), b"old").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(35));
        fs::create_dir_all(&new_dir).unwrap();
        fs::write(new_dir.join("AsusSplendid.exe"), b"new").unwrap();

        let picked = find_newest_driverstore_file_in(
            &base,
            "asussci2.inf_",
            &Path::new("ASUSOptimization").join("AsusSplendid.exe"),
        )
        .expect("should resolve newest AsusSplendid.exe");

        assert!(
            picked.to_string_lossy().contains("asussci2.inf_amd64_9dc_new"),
            "expected newest DriverStore package, got: {}",
            picked.display()
        );
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn verify_ai_noise_canceling_mic_v4_and_legacy_mapping() {
        assert_eq!(parse_ai_noise_canceling_mic("0", Some("4")), "off");
        assert_eq!(parse_ai_noise_canceling_mic("7", Some("4")), "single_presenter");
        assert_eq!(parse_ai_noise_canceling_mic("6", Some("4")), "multi_presenter");
        assert_eq!(parse_ai_noise_canceling_mic("1", Some("4")), "basic");
        assert_eq!(parse_ai_noise_canceling_mic("1", None), "single_presenter");
        assert_eq!(parse_ai_noise_canceling_mic("2", None), "multi_presenter");
        assert_eq!(parse_ai_noise_canceling_mic("3", None), "basic");
    }
}
