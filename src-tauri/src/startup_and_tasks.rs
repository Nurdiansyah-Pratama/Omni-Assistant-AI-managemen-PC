//! 100% Native Win32 Startup Manager, Task Manager Snapshot, Installed Apps Reader,
//! and Safe User-Approval Gate (ZERO PowerShell spawns for Registry/Process/Temp operations!).

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sysinfo::{Disks, ProcessesToUpdate, System};
use tauri::{AppHandle, Emitter};

use crate::asus_acpi;
use crate::hardware;

const RUN_SUBKEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const APPROVED_RUN_SUBKEY: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
const STARTUP_VALUE_NAME: &str = "Omni Assistant";
const ELEVATED_TASK_NAME: &str = "OmniAssistantAutoStart";
pub const APPROVAL_TTL_SECS: i64 = 300;
pub const DEFAULT_TEMP_MIN_AGE_SECS: u64 = 24 * 3600;

const PROTECTED_PROCESSES: &[&str] = &[
    "system",
    "idle",
    "registry",
    "smss",
    "csrss",
    "wininit",
    "winlogon",
    "services",
    "lsass",
    "svchost",
    "dwm",
    "fontdrvhost",
    "sihost",
    "explorer",
    "taskhostw",
    "shellexperiencehost",
    "startmenuexperiencehost",
    "searchhost",
    "msmpeng",
    "securityhealthservice",
    "memory compression",
    "omni assistant",
    "omni-assistant-rust",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupAppStatus {
    pub enabled: bool,
    pub mode: String,
    pub is_admin: bool,
    pub elevated_task_registered: bool,
    pub elevated_task_path_matches: bool,
    pub disabled_by_windows_task_manager: bool,
    pub supported: bool,
    pub executable_path: Option<String>,
    pub registered_command: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskManagerProcess {
    pub pid: u32,
    pub name: String,
    pub memory_mb: u64,
    pub cpu_seconds: f64,
    pub priority: String,
    pub window_title: String,
    pub protected: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupAppEntry {
    pub name: String,
    pub command: String,
    pub location: String,
    pub can_disable_safely: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledAppEntry {
    pub name: String,
    pub publisher: String,
    pub version: String,
    pub size_mb: Option<u64>,
    pub uninstall_string: String,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PcManagerStatus {
    pub installed: bool,
    pub service_running: bool,
    pub app_open: bool,
    pub package_family_name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskManagerSnapshot {
    pub pc_manager: PcManagerStatus,
    pub top_processes: Vec<TaskManagerProcess>,
    pub startup_apps: Vec<StartupAppEntry>,
    pub temp_junk_mb: f64,
    pub temp_junk_files: usize,
    pub system_drive_free_gb: Option<f64>,
    pub system_drive_total_gb: Option<f64>,
    pub sampled_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingApproval {
    pub id: String,
    pub action_type: String,
    pub title: String,
    pub target: String,
    pub reason: String,
    pub risk: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub via_pc_manager: Option<bool>,
    pub payload: Value,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result_message: Option<String>,
    pub created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved_at: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestApprovalInput {
    pub action_type: String,
    pub title: String,
    pub target: String,
    pub reason: String,
    pub risk: Option<String>,
    pub via_pc_manager: Option<bool>,
    pub payload: Option<Value>,
}

/* ============================================================================
 * Native Win32 Registry Helpers (Zero reg.exe / Zero PowerShell!)
 * ============================================================================ */

#[cfg(windows)]
mod win_reg {
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegEnumKeyExW, RegEnumValueW, RegOpenKeyExW,
        RegQueryValueExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ,
        KEY_SET_VALUE, REG_BINARY, REG_DWORD, REG_EXPAND_SZ, REG_OPTION_NON_VOLATILE, REG_SZ,
        REG_VALUE_TYPE,
    };

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn decode_utf16_bytes(buf: &[u8]) -> String {
        let u16s: Vec<u16> = buf
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        let end = u16s.iter().position(|&c| c == 0).unwrap_or(u16s.len());
        String::from_utf16_lossy(&u16s[..end]).trim().to_string()
    }

    pub fn read_string(root: HKEY, subkey: &str, name: &str) -> Option<String> {
        unsafe {
            let mut hkey = HKEY::default();
            let sub_w = to_wide(subkey);
            if RegOpenKeyExW(root, PCWSTR(sub_w.as_ptr()), Some(0), KEY_READ, &mut hkey) != ERROR_SUCCESS {
                return None;
            }
            let name_w = to_wide(name);
            let mut ty = REG_VALUE_TYPE(0);
            let mut size = 0u32;
            let res = RegQueryValueExW(hkey, PCWSTR(name_w.as_ptr()), None, Some(&mut ty), None, Some(&mut size));
            if res != ERROR_SUCCESS || size == 0 {
                let _ = RegCloseKey(hkey);
                return None;
            }
            let mut buf = vec![0u8; size as usize];
            let res2 = RegQueryValueExW(
                hkey,
                PCWSTR(name_w.as_ptr()),
                None,
                Some(&mut ty),
                Some(buf.as_mut_ptr()),
                Some(&mut size),
            );
            let _ = RegCloseKey(hkey);
            if res2 != ERROR_SUCCESS {
                return None;
            }
            if ty == REG_SZ || ty == REG_EXPAND_SZ {
                let s = decode_utf16_bytes(&buf[..size as usize]);
                (!s.is_empty()).then_some(s)
            } else {
                None
            }
        }
    }

    pub fn read_dword(root: HKEY, subkey: &str, name: &str) -> Option<u32> {
        unsafe {
            let mut hkey = HKEY::default();
            let sub_w = to_wide(subkey);
            if RegOpenKeyExW(root, PCWSTR(sub_w.as_ptr()), Some(0), KEY_READ, &mut hkey) != ERROR_SUCCESS {
                return None;
            }
            let name_w = to_wide(name);
            let mut ty = REG_VALUE_TYPE(0);
            let mut val = 0u32;
            let mut size = 4u32;
            let res = RegQueryValueExW(
                hkey,
                PCWSTR(name_w.as_ptr()),
                None,
                Some(&mut ty),
                Some(&mut val as *mut u32 as *mut u8),
                Some(&mut size),
            );
            let _ = RegCloseKey(hkey);
            if res == ERROR_SUCCESS && ty == REG_DWORD {
                Some(val)
            } else {
                None
            }
        }
    }

    pub fn read_binary_first_byte(root: HKEY, subkey: &str, name: &str) -> Option<u8> {
        unsafe {
            let mut hkey = HKEY::default();
            let sub_w = to_wide(subkey);
            if RegOpenKeyExW(root, PCWSTR(sub_w.as_ptr()), Some(0), KEY_READ, &mut hkey) != ERROR_SUCCESS {
                return None;
            }
            let name_w = to_wide(name);
            let mut ty = REG_VALUE_TYPE(0);
            let mut buf = [0u8; 32];
            let mut size = buf.len() as u32;
            let res = RegQueryValueExW(
                hkey,
                PCWSTR(name_w.as_ptr()),
                None,
                Some(&mut ty),
                Some(buf.as_mut_ptr()),
                Some(&mut size),
            );
            let _ = RegCloseKey(hkey);
            if res == ERROR_SUCCESS && ty == REG_BINARY && size > 0 {
                Some(buf[0])
            } else {
                None
            }
        }
    }

    pub fn write_hkcu_string(subkey: &str, name: &str, value: &str) -> Result<(), String> {
        unsafe {
            let mut hkey = HKEY::default();
            let sub_w = to_wide(subkey);
            let status = RegCreateKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(sub_w.as_ptr()),
                Some(0),
                PCWSTR::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_SET_VALUE,
                None,
                &mut hkey,
                None,
            );
            if status != ERROR_SUCCESS {
                return Err(format!("Gagal membuka registry HKCU\\{subkey}: {status:?}"));
            }
            let name_w = to_wide(name);
            let val_w = to_wide(value);
            let bytes = std::slice::from_raw_parts(val_w.as_ptr() as *const u8, val_w.len() * 2);
            let st2 = RegSetValueExW(hkey, PCWSTR(name_w.as_ptr()), Some(0), REG_SZ, Some(bytes));
            let _ = RegCloseKey(hkey);
            if st2 != ERROR_SUCCESS {
                return Err(format!("Gagal menulis registry value '{name}': {st2:?}"));
            }
            Ok(())
        }
    }

    pub fn delete_hkcu_value(subkey: &str, name: &str) -> bool {
        unsafe {
            let mut hkey = HKEY::default();
            let sub_w = to_wide(subkey);
            if RegOpenKeyExW(HKEY_CURRENT_USER, PCWSTR(sub_w.as_ptr()), Some(0), KEY_SET_VALUE, &mut hkey)
                != ERROR_SUCCESS
            {
                return false;
            }
            let name_w = to_wide(name);
            let ok = RegDeleteValueW(hkey, PCWSTR(name_w.as_ptr())) == ERROR_SUCCESS;
            let _ = RegCloseKey(hkey);
            ok
        }
    }

    pub fn enum_string_values(root: HKEY, subkey: &str) -> Vec<(String, String)> {
        let mut out = Vec::new();
        unsafe {
            let mut hkey = HKEY::default();
            let sub_w = to_wide(subkey);
            if RegOpenKeyExW(root, PCWSTR(sub_w.as_ptr()), Some(0), KEY_READ, &mut hkey) != ERROR_SUCCESS {
                return out;
            }
            let mut idx = 0u32;
            loop {
                let mut name_buf = [0u16; 260];
                let mut name_len = name_buf.len() as u32;
                let mut ty = 0u32;
                let mut data_buf = [0u8; 2048];
                let mut data_len = data_buf.len() as u32;
                let st = RegEnumValueW(
                    hkey,
                    idx,
                    Some(PWSTR(name_buf.as_mut_ptr())),
                    &mut name_len,
                    None,
                    Some(&mut ty),
                    Some(data_buf.as_mut_ptr()),
                    Some(&mut data_len),
                );
                if st != ERROR_SUCCESS {
                    break;
                }
                idx += 1;
                let reg_ty = REG_VALUE_TYPE(ty);
                if reg_ty == REG_SZ || reg_ty == REG_EXPAND_SZ {
                    let name = String::from_utf16_lossy(&name_buf[..name_len as usize]).trim().to_string();
                    let val = decode_utf16_bytes(&data_buf[..data_len as usize]);
                    if !name.is_empty() && !val.is_empty() {
                        out.push((name, val));
                    }
                }
            }
            let _ = RegCloseKey(hkey);
        }
        out
    }

    pub fn enum_subkeys(root: HKEY, subkey: &str) -> Vec<String> {
        let mut out = Vec::new();
        unsafe {
            let mut hkey = HKEY::default();
            let sub_w = to_wide(subkey);
            if RegOpenKeyExW(root, PCWSTR(sub_w.as_ptr()), Some(0), KEY_READ, &mut hkey) != ERROR_SUCCESS {
                return out;
            }
            let mut idx = 0u32;
            loop {
                let mut name_buf = [0u16; 260];
                let mut name_len = name_buf.len() as u32;
                let st = RegEnumKeyExW(
                    hkey,
                    idx,
                    Some(PWSTR(name_buf.as_mut_ptr())),
                    &mut name_len,
                    None,
                    Some(PWSTR::null()),
                    None,
                    None,
                );
                if st != ERROR_SUCCESS {
                    break;
                }
                idx += 1;
                let s = String::from_utf16_lossy(&name_buf[..name_len as usize]).trim().to_string();
                if !s.is_empty() {
                    out.push(s);
                }
            }
            let _ = RegCloseKey(hkey);
        }
        out
    }

    pub fn hkcu() -> HKEY {
        HKEY_CURRENT_USER
    }

    pub fn hklm() -> HKEY {
        HKEY_LOCAL_MACHINE
    }
}

/* ============================================================================
 * Windows Startup Manager
 * ============================================================================ */

fn current_exe_path_string() -> Option<String> {
    std::env::current_exe()
        .ok()
        .map(|p| p.to_string_lossy().to_string())
}

fn check_elevated_task() -> (bool, Option<String>) {
    let mut cmd = Command::new("schtasks.exe");
    cmd.args(["/Query", "/TN", ELEVATED_TASK_NAME, "/FO", "LIST"]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    match cmd.output() {
        Ok(o) if o.status.success() => {
            let text = String::from_utf8_lossy(&o.stdout).to_string();
            (true, Some(text.lines().take(3).collect::<Vec<_>>().join(" ")))
        }
        Ok(o) => {
            let err = String::from_utf8_lossy(&o.stderr).to_ascii_lowercase();
            if err.contains("access is denied") || err.contains("akses ditolak") {
                (true, None)
            } else {
                (false, None)
            }
        }
        Err(_) => (false, None),
    }
}

pub fn get_startup_status() -> StartupAppStatus {
    let exe = current_exe_path_string();
    let is_admin = hardware::is_process_elevated();

    #[cfg(windows)]
    let (reg_cmd, disabled_by_tm) = {
        let cmd = win_reg::read_string(win_reg::hkcu(), RUN_SUBKEY, STARTUP_VALUE_NAME);
        let first = win_reg::read_binary_first_byte(win_reg::hkcu(), APPROVED_RUN_SUBKEY, STARTUP_VALUE_NAME);
        let disabled = first.is_some_and(|b| b != 0x02 && b != 0x06);
        (cmd, disabled)
    };
    #[cfg(not(windows))]
    let (reg_cmd, disabled_by_tm): (Option<String>, bool) = (None, false);

    let (task_exists, _task_info) = check_elevated_task();
    let reg_enabled = reg_cmd.is_some() && !disabled_by_tm;
    let enabled = reg_enabled || task_exists;
    let mode = if task_exists && !reg_enabled {
        "elevated_task"
    } else if reg_enabled {
        "registry"
    } else {
        "disabled"
    };

    let message = if disabled_by_tm {
        "Startup Omni dinonaktifkan lewat Windows Task Manager. Aktifkan kembali dengan tombol di bawah."
    } else if reg_enabled {
        "Aktif — Omni Assistant Rust Core berjalan otomatis saat Windows menyala (tanpa UAC, ~9 MB Private RAM)."
    } else if task_exists {
        "Aktif via Windows Task Scheduler (OmniAssistantAutoStart)."
    } else {
        "Startup otomatis nonaktif. Aktifkan agar proteksi baterai & suhu ASUS langsung berjalan saat boot."
    };

    StartupAppStatus {
        enabled,
        mode: mode.to_string(),
        is_admin,
        elevated_task_registered: task_exists,
        elevated_task_path_matches: reg_cmd
            .as_deref()
            .zip(exe.as_deref())
            .is_some_and(|(c, e)| c.to_ascii_lowercase().contains(&e.to_ascii_lowercase())),
        disabled_by_windows_task_manager: disabled_by_tm,
        supported: cfg!(windows),
        executable_path: exe,
        registered_command: reg_cmd,
        message: message.to_string(),
    }
}

pub fn set_startup_enabled(enabled: bool) -> Result<StartupAppStatus, String> {
    #[cfg(windows)]
    {
        if enabled {
            let exe = current_exe_path_string()
                .ok_or_else(|| "Path executable Omni Assistant tidak ditemukan.".to_string())?;
            let value = format!("\"{exe}\" --startup");
            win_reg::write_hkcu_string(RUN_SUBKEY, STARTUP_VALUE_NAME, &value)?;
            let _ = win_reg::delete_hkcu_value(APPROVED_RUN_SUBKEY, STARTUP_VALUE_NAME);
        } else {
            let _ = win_reg::delete_hkcu_value(RUN_SUBKEY, STARTUP_VALUE_NAME);
            let _ = win_reg::delete_hkcu_value(RUN_SUBKEY, "electron.app.Omni Assistant");
            let _ = win_reg::delete_hkcu_value(RUN_SUBKEY, "omni-assistant");
        }
    }
    Ok(get_startup_status())
}

pub fn open_startup_settings() -> Result<(), String> {
    asus_acpi::open_shell_target("ms-settings:startupapps")
}

/* ============================================================================
 * Native Task Manager Snapshot & Installed Apps Reader (Zero PowerShell!)
 * ============================================================================ */

fn is_protected_process(name: &str) -> bool {
    let clean = name.trim().to_ascii_lowercase();
    let stem = clean.strip_suffix(".exe").unwrap_or(&clean);
    PROTECTED_PROCESSES.contains(&stem)
}

fn scan_temp_dir_stats() -> (f64, usize) {
    let temp_dir = std::env::temp_dir();
    let mut bytes = 0u64;
    let mut files = 0usize;

    fn walk(dir: &Path, depth: u8, bytes: &mut u64, files: &mut usize) {
        if depth > 2 || *files > 4000 {
            return;
        }
        let Ok(rd) = fs::read_dir(dir) else {
            return;
        };
        for entry in rd.flatten() {
            let path = entry.path();
            if let Ok(meta) = entry.metadata() {
                if meta.is_file() {
                    *bytes = bytes.saturating_add(meta.len());
                    *files += 1;
                } else if meta.is_dir() && depth < 2 {
                    walk(&path, depth + 1, bytes, files);
                }
            }
        }
    }

    walk(&temp_dir, 0, &mut bytes, &mut files);
    let mb = ((bytes as f64 / (1024.0 * 1024.0)) * 10.0).round() / 10.0;
    (mb, files)
}

pub fn list_startup_apps_native() -> Vec<StartupAppEntry> {
    let mut apps = Vec::new();
    #[cfg(windows)]
    {
        for (name, cmd) in win_reg::enum_string_values(win_reg::hkcu(), RUN_SUBKEY) {
            apps.push(StartupAppEntry {
                can_disable_safely: !name.to_ascii_lowercase().contains("securityhealth"),
                name,
                command: cmd,
                location: "HKCU".to_string(),
            });
        }
        for (name, cmd) in win_reg::enum_string_values(win_reg::hklm(), RUN_SUBKEY) {
            apps.push(StartupAppEntry {
                name,
                command: cmd,
                location: "HKLM".to_string(),
                can_disable_safely: false,
            });
        }
    }
    if let Ok(appdata) = std::env::var("APPDATA") {
        let folder = PathBuf::from(appdata)
            .join("Microsoft")
            .join("Windows")
            .join("Start Menu")
            .join("Programs")
            .join("Startup");
        if let Ok(rd) = fs::read_dir(folder) {
            for entry in rd.flatten() {
                let p = entry.path();
                if p.is_file() {
                    let fname = entry.file_name().to_string_lossy().to_string();
                    if !fname.eq_ignore_ascii_case("desktop.ini") {
                        apps.push(StartupAppEntry {
                            name: fname,
                            command: p.to_string_lossy().to_string(),
                            location: "StartupFolder".to_string(),
                            can_disable_safely: true,
                        });
                    }
                }
            }
        }
    }
    apps
}

pub fn get_task_manager_snapshot() -> TaskManagerSnapshot {
    let mut sys = System::new();
    sys.refresh_processes(ProcessesToUpdate::All, true);

    let mut procs: Vec<TaskManagerProcess> = sys
        .processes()
        .iter()
        .map(|(pid, proc_info)| {
            let name = proc_info.name().to_string_lossy().to_string();
            let mem_mb = proc_info.memory() / (1024 * 1024);
            let cpu_sec = (proc_info.run_time() as f64).min(999_999.0);
            TaskManagerProcess {
                pid: pid.as_u32(),
                protected: is_protected_process(&name),
                name,
                memory_mb: mem_mb,
                cpu_seconds: cpu_sec,
                priority: "Normal".to_string(),
                window_title: String::new(),
            }
        })
        .collect();
    procs.sort_by(|a, b| b.memory_mb.cmp(&a.memory_mb));
    procs.truncate(25);

    let disks = Disks::new_with_refreshed_list();
    let mut c_free = None;
    let mut c_total = None;
    for d in disks.list() {
        let m = d.mount_point().to_string_lossy().to_ascii_uppercase();
        if m.starts_with("C:") {
            let total_gb = ((d.total_space() as f64 / 1_073_741_824.0) * 10.0).round() / 10.0;
            let free_gb = ((d.available_space() as f64 / 1_073_741_824.0) * 10.0).round() / 10.0;
            c_free = Some(free_gb);
            c_total = Some(total_gb);
            break;
        }
    }

    let (temp_junk_mb, temp_junk_files) = scan_temp_dir_stats();

    TaskManagerSnapshot {
        pc_manager: crate::hardware::detect_pc_manager_status(),
        top_processes: procs,
        startup_apps: list_startup_apps_native(),
        temp_junk_mb,
        temp_junk_files,
        system_drive_free_gb: c_free,
        system_drive_total_gb: c_total,
        sampled_at: Utc::now().to_rfc3339(),
    }
}

pub fn list_installed_apps_native(query: Option<&str>) -> Vec<InstalledAppEntry> {
    let q = query.unwrap_or("").trim().to_ascii_lowercase();
    let mut apps = Vec::new();
    let mut seen = HashSet::new();

    #[cfg(windows)]
    {
        let roots = [
            (win_reg::hklm(), r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall", "HKLM"),
            (win_reg::hklm(), r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall", "HKLM"),
            (win_reg::hkcu(), r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall", "HKCU"),
        ];

        for (root, base_key, src) in roots {
            for sub in win_reg::enum_subkeys(root, base_key) {
                let full = format!("{base_key}\\{sub}");
                let Some(name) = win_reg::read_string(root, &full, "DisplayName") else {
                    continue;
                };
                if !q.is_empty() && !name.to_ascii_lowercase().contains(&q) {
                    continue;
                }
                let key_norm = name.to_ascii_lowercase();
                if !seen.insert(key_norm) {
                    continue;
                }
                let publisher = win_reg::read_string(root, &full, "Publisher").unwrap_or_default();
                let version = win_reg::read_string(root, &full, "DisplayVersion").unwrap_or_default();
                let uninstall = win_reg::read_string(root, &full, "UninstallString").unwrap_or_default();
                let size_mb = win_reg::read_dword(root, &full, "EstimatedSize").map(|kb| (kb as u64) / 1024);
                apps.push(InstalledAppEntry {
                    name,
                    publisher,
                    version,
                    size_mb,
                    uninstall_string: uninstall,
                    source: src.to_string(),
                });
            }
        }
    }

    apps.sort_by(|a, b| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()));
    apps.truncate(60);
    apps
}

/* ============================================================================
 * Safe User-Approval Gate (Bound Process Identity + Expiration + Safe Temp Age)
 * ============================================================================ */

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessIdentity {
    pub pid: u32,
    pub name: String,
    pub start_time: u64,
}

#[derive(Debug, Clone, Default)]
pub struct TempCleanupStats {
    pub removed_files: usize,
    pub removed_dirs: usize,
    pub freed_bytes: u64,
    pub skipped_recent: usize,
    pub skipped_symlinks: usize,
    pub skipped_locked: usize,
    #[allow(dead_code)]
    pub dry_run: bool,
}

impl TempCleanupStats {
    pub fn freed_mb(&self) -> f64 {
        ((self.freed_bytes as f64 / (1024.0 * 1024.0)) * 10.0).round() / 10.0
    }
}

fn normalize_proc_stem(name: &str) -> String {
    let low = name.trim().to_ascii_lowercase();
    low.strip_suffix(".exe").unwrap_or(&low).to_string()
}

/// Verifies that a target PID still resolves to the exact non-protected process
/// identity (name + start_time) captured when user approval was requested.
pub fn verify_bound_process_identity(
    processes: &[ProcessIdentity],
    want_pid: u32,
    expected_name: &str,
    expected_start_time: Option<u64>,
) -> Result<ProcessIdentity, String> {
    if is_protected_process(expected_name) {
        return Err(format!(
            "Proses sistem '{expected_name}' dilindungi dan tidak boleh dihentikan."
        ));
    }
    let found = processes
        .iter()
        .find(|p| p.pid == want_pid)
        .ok_or_else(|| format!("Proses PID {want_pid} ('{expected_name}') sudah tidak berjalan."))?;

    if is_protected_process(&found.name) {
        return Err(format!(
            "PID {want_pid} saat ini merujuk ke proses sistem dilindungi '{}'; eksekusi dibatalkan.",
            found.name
        ));
    }

    let expected_stem = normalize_proc_stem(expected_name);
    let actual_stem = normalize_proc_stem(&found.name);
    if !expected_stem.is_empty() && expected_stem != actual_stem {
        return Err(format!(
            "Identitas PID {want_pid} berubah (disetujui: '{expected_name}', aktual: '{}'); eksekusi dibatalkan demi keamanan.",
            found.name
        ));
    }

    if let Some(bound_start) = expected_start_time {
        if found.start_time != bound_start {
            return Err(format!(
                "PID {want_pid} telah dipakai ulang oleh proses baru (start_time berubah); silakan buat permintaan izin baru."
            ));
        }
    }

    Ok(found.clone())
}

/// Safe `%TEMP%` cleaner: skips symlinks, skips files/folders modified within `min_age_secs`,
/// never calls blind `remove_dir_all`, and supports `dry_run` preview mode.
pub fn clean_temp_dir_safe(dir: &Path, min_age_secs: u64, dry_run: bool) -> TempCleanupStats {
    let mut stats = TempCleanupStats {
        dry_run,
        ..TempCleanupStats::default()
    };
    let now = std::time::SystemTime::now();
    let min_age = std::time::Duration::from_secs(min_age_secs);

    fn walk_clean(
        dir: &Path,
        depth: u8,
        now: std::time::SystemTime,
        min_age: std::time::Duration,
        dry_run: bool,
        stats: &mut TempCleanupStats,
    ) {
        if depth > 3 {
            return;
        }
        let Ok(rd) = fs::read_dir(dir) else {
            return;
        };
        for entry in rd.flatten() {
            let path = entry.path();
            let Ok(sym_meta) = fs::symlink_metadata(&path) else {
                stats.skipped_locked += 1;
                continue;
            };
            if sym_meta.file_type().is_symlink() {
                stats.skipped_symlinks += 1;
                continue;
            }
            let age = sym_meta
                .modified()
                .ok()
                .and_then(|m| now.duration_since(m).ok());
            let is_old_enough = age.is_some_and(|d| d >= min_age);

            if sym_meta.is_file() {
                if !is_old_enough {
                    stats.skipped_recent += 1;
                    continue;
                }
                let sz = sym_meta.len();
                if dry_run {
                    stats.removed_files += 1;
                    stats.freed_bytes = stats.freed_bytes.saturating_add(sz);
                } else if fs::remove_file(&path).is_ok() {
                    stats.removed_files += 1;
                    stats.freed_bytes = stats.freed_bytes.saturating_add(sz);
                } else {
                    stats.skipped_locked += 1;
                }
            } else if sym_meta.is_dir() {
                walk_clean(&path, depth + 1, now, min_age, dry_run, stats);
                if is_old_enough && !dry_run {
                    let is_empty = fs::read_dir(&path)
                        .ok()
                        .map(|mut it| it.next().is_none())
                        .unwrap_or(false);
                    if is_empty && fs::remove_dir(&path).is_ok() {
                        stats.removed_dirs += 1;
                    }
                }
            }
        }
    }

    walk_clean(dir, 0, now, min_age, dry_run, &mut stats);
    stats
}

fn is_approval_expired(expires_at: Option<&str>, now: chrono::DateTime<Utc>) -> bool {
    let Some(exp_str) = expires_at else {
        return false;
    };
    chrono::DateTime::parse_from_rfc3339(exp_str)
        .map(|dt| now > dt.with_timezone(&Utc))
        .unwrap_or(true)
}

pub struct ApprovalGate {
    items: Vec<PendingApproval>,
}

impl ApprovalGate {
    pub fn new() -> Self {
        Self { items: Vec::new() }
    }

    pub fn list(&self) -> Vec<PendingApproval> {
        self.items.iter().take(20).cloned().collect()
    }

    fn emit_update(&self, app: Option<&AppHandle>) {
        if let Some(handle) = app {
            let _ = handle.emit("assistant:approvals-changed", self.list());
        }
    }

    pub fn request(&mut self, input: RequestApprovalInput, app: Option<&AppHandle>) -> PendingApproval {
        let now = Utc::now();
        let mut payload = input.payload.unwrap_or_else(|| json!({}));

        // Immediately block critical Windows system processes & bind PID -> (name, start_time)
        if input.action_type == "end_process" || input.action_type == "set_process_priority" {
            let requested_name = payload["processName"]
                .as_str()
                .unwrap_or(&input.target)
                .trim()
                .to_string();
            if is_protected_process(&requested_name) {
                let rejected = PendingApproval {
                    id: format!("appr-{:x}-{}", now.timestamp_millis(), self.items.len() + 1),
                    action_type: input.action_type,
                    title: input.title,
                    target: input.target.clone(),
                    reason: input.reason,
                    risk: input.risk.unwrap_or_else(|| "high".to_string()),
                    via_pc_manager: input.via_pc_manager,
                    payload,
                    status: "rejected".to_string(),
                    result_message: Some(format!(
                        "Proses sistem penting '{}' dilindungi dan tidak boleh diubah/ditutup.",
                        input.target
                    )),
                    created_at: now.to_rfc3339(),
                    expires_at: None,
                    resolved_at: Some(now.to_rfc3339()),
                };
                self.items.insert(0, rejected.clone());
                self.items.truncate(20);
                self.emit_update(app);
                return rejected;
            }

            if let Some(want_pid) = payload["pid"].as_u64().map(|p| p as u32) {
                let mut sys = System::new();
                sys.refresh_processes(ProcessesToUpdate::All, true);
                let live_proc = sys.processes().iter().find(|(p, _)| p.as_u32() == want_pid);
                match live_proc {
                    Some((_, info)) => {
                        let actual_name = info.name().to_string_lossy().to_string();
                        if is_protected_process(&actual_name) {
                            let rejected = PendingApproval {
                                id: format!("appr-{:x}-{}", now.timestamp_millis(), self.items.len() + 1),
                                action_type: input.action_type,
                                title: input.title,
                                target: actual_name.clone(),
                                reason: input.reason,
                                risk: "high".to_string(),
                                via_pc_manager: input.via_pc_manager,
                                payload,
                                status: "rejected".to_string(),
                                result_message: Some(format!(
                                    "PID {want_pid} merujuk ke proses sistem dilindungi '{actual_name}'."
                                )),
                                created_at: now.to_rfc3339(),
                                expires_at: None,
                                resolved_at: Some(now.to_rfc3339()),
                            };
                            self.items.insert(0, rejected.clone());
                            self.items.truncate(20);
                            self.emit_update(app);
                            return rejected;
                        }
                        if let Some(obj) = payload.as_object_mut() {
                            obj.insert("boundProcessName".to_string(), json!(actual_name));
                            obj.insert("boundStartTime".to_string(), json!(info.start_time()));
                        }
                    }
                    None => {
                        let rejected = PendingApproval {
                            id: format!("appr-{:x}-{}", now.timestamp_millis(), self.items.len() + 1),
                            action_type: input.action_type,
                            title: input.title,
                            target: input.target,
                            reason: input.reason,
                            risk: input.risk.unwrap_or_else(|| "high".to_string()),
                            via_pc_manager: input.via_pc_manager,
                            payload,
                            status: "rejected".to_string(),
                            result_message: Some(format!(
                                "PID {want_pid} tidak ditemukan saat permintaan izin dibuat."
                            )),
                            created_at: now.to_rfc3339(),
                            expires_at: None,
                            resolved_at: Some(now.to_rfc3339()),
                        };
                        self.items.insert(0, rejected.clone());
                        self.items.truncate(20);
                        self.emit_update(app);
                        return rejected;
                    }
                }
            }
        }

        let expires_at = (now + chrono::Duration::seconds(APPROVAL_TTL_SECS)).to_rfc3339();
        let item = PendingApproval {
            id: format!("appr-{:x}-{}", now.timestamp_millis(), self.items.len() + 1),
            action_type: input.action_type,
            title: input.title,
            target: input.target,
            reason: input.reason,
            risk: input.risk.unwrap_or_else(|| "high".to_string()),
            via_pc_manager: input.via_pc_manager,
            payload,
            status: "pending".to_string(),
            result_message: None,
            created_at: now.to_rfc3339(),
            expires_at: Some(expires_at),
            resolved_at: None,
        };
        self.items.insert(0, item.clone());
        self.items.truncate(20);
        self.emit_update(app);
        item
    }

    pub fn reject(&mut self, id: &str, app: Option<&AppHandle>) -> Option<PendingApproval> {
        let item = self.items.iter_mut().find(|i| i.id == id && i.status == "pending")?;
        item.status = "rejected".to_string();
        item.result_message = Some("Dibatalkan oleh pengguna.".to_string());
        item.resolved_at = Some(Utc::now().to_rfc3339());
        let cloned = item.clone();
        self.emit_update(app);
        Some(cloned)
    }

    pub fn approve(&mut self, id: &str, app: Option<&AppHandle>) -> Option<PendingApproval> {
        let idx = self
            .items
            .iter()
            .position(|i| i.id == id && i.status == "pending")?;

        let now = Utc::now();
        if is_approval_expired(self.items[idx].expires_at.as_deref(), now) {
            let item = &mut self.items[idx];
            item.status = "expired".to_string();
            item.result_message = Some(
                "Permintaan izin telah kedaluwarsa (>5 menit). Buat permintaan baru jika masih diperlukan.".to_string(),
            );
            item.resolved_at = Some(now.to_rfc3339());
            let cloned = item.clone();
            self.emit_update(app);
            return Some(cloned);
        }

        let action_type = self.items[idx].action_type.clone();
        let target = self.items[idx].target.clone();
        let via_pc_manager = self.items[idx].via_pc_manager;
        let payload = self.items[idx].payload.clone();

        let exec_res = execute_approved_action(&action_type, &target, via_pc_manager, &payload);
        let item = &mut self.items[idx];
        match exec_res {
            Ok(msg) => {
                item.status = "approved".to_string();
                item.result_message = Some(msg);
            }
            Err(err) => {
                item.status = "failed".to_string();
                item.result_message = Some(err);
            }
        }
        item.resolved_at = Some(now.to_rfc3339());
        let cloned = item.clone();
        self.emit_update(app);
        Some(cloned)
    }
}

fn execute_approved_action(
    action_type: &str,
    target: &str,
    via_pc_manager: Option<bool>,
    payload: &Value,
) -> Result<String, String> {
    match action_type {
        "end_process" => {
            let expected_name = payload["boundProcessName"]
                .as_str()
                .or_else(|| payload["processName"].as_str())
                .unwrap_or(target);
            if is_protected_process(expected_name) {
                return Err(format!(
                    "Proses sistem '{}' dilindungi dan tidak boleh dihentikan.",
                    expected_name
                ));
            }
            let pid_opt = payload["pid"].as_u64().map(|p| p as u32);
            let bound_start = payload["boundStartTime"].as_u64();

            let mut sys = System::new();
            sys.refresh_processes(ProcessesToUpdate::All, true);

            if let Some(want_pid) = pid_opt {
                let live_identities: Vec<ProcessIdentity> = sys
                    .processes()
                    .iter()
                    .map(|(p, info)| ProcessIdentity {
                        pid: p.as_u32(),
                        name: info.name().to_string_lossy().to_string(),
                        start_time: info.start_time(),
                    })
                    .collect();
                let verified = verify_bound_process_identity(
                    &live_identities,
                    want_pid,
                    expected_name,
                    bound_start,
                )?;
                let killed = sys
                    .processes()
                    .iter()
                    .find(|(p, _)| p.as_u32() == verified.pid)
                    .map(|(_, info)| info.kill())
                    .unwrap_or(false);
                if killed {
                    Ok(format!(
                        "Berhasil menghentikan proses '{}' (PID {}, terverifikasi).",
                        verified.name, verified.pid
                    ))
                } else {
                    Err(format!(
                        "Gagal menghentikan '{}' (PID {}) — membutuhkan izin lebih tinggi.",
                        verified.name, verified.pid
                    ))
                }
            } else {
                let mut killed = 0usize;
                let expected_stem = normalize_proc_stem(expected_name);
                for (_, proc_info) in sys.processes() {
                    let actual_name = proc_info.name().to_string_lossy().to_string();
                    if normalize_proc_stem(&actual_name) == expected_stem
                        && !is_protected_process(&actual_name)
                    {
                        if proc_info.kill() {
                            killed += 1;
                        }
                    }
                }
                if killed > 0 {
                    Ok(format!("Berhasil menghentikan {killed} proses '{expected_name}'."))
                } else {
                    Err(format!(
                        "Proses '{expected_name}' tidak ditemukan atau membutuhkan izin lebih tinggi."
                    ))
                }
            }
        }
        "clean_temp_files" => {
            let min_age_secs = payload["minAgeHours"]
                .as_u64()
                .map(|h| h.clamp(1, 24 * 30) * 3600)
                .unwrap_or(DEFAULT_TEMP_MIN_AGE_SECS);
            let dry_run = payload["dryRun"].as_bool().unwrap_or(false);
            let stats = clean_temp_dir_safe(&std::env::temp_dir(), min_age_secs, dry_run);
            if dry_run {
                return Ok(format!(
                    "[Dry-Run] Kandidat pembersihan %TEMP% (>24 jam): {} file (~{:.1} MB). Dilewati {} file baru & {} symlink.",
                    stats.removed_files,
                    stats.freed_mb(),
                    stats.skipped_recent,
                    stats.skipped_symlinks
                ));
            }
            Ok(format!(
                "Pembersihan %TEMP% aman (>24 jam) selesai: {} file & {} folder kosong dihapus (~{:.1} MB dibebaskan; {} file baru dilewati).",
                stats.removed_files,
                stats.removed_dirs,
                stats.freed_mb(),
                stats.skipped_recent
            ))
        }
        "disable_startup_app" => {
            let loc = payload["location"].as_str().unwrap_or("HKCU");
            let name = payload["name"].as_str().unwrap_or(target);
            if loc == "StartupFolder" {
                let p = Path::new(payload["command"].as_str().unwrap_or(""));
                if p.exists() && fs::remove_file(p).is_ok() {
                    return Ok(format!("Startup shortcut '{name}' berhasil dinonaktifkan."));
                }
                return Err(format!("Gagal menghapus shortcut startup '{name}'."));
            }
            #[cfg(windows)]
            if loc == "HKCU" {
                if win_reg::delete_hkcu_value(RUN_SUBKEY, name) {
                    return Ok(format!("Startup HKCU '{name}' berhasil dinonaktifkan."));
                }
            }
            Err(format!("Startup '{name}' ({loc}) membutuhkan hak Administrator atau sudah tidak ada."))
        }
        "uninstall_app" => {
            // Never execute raw registry UninstallString blindly; open official Windows / PC Manager UI
            let use_pcm = via_pc_manager != Some(false);
            if use_pcm && crate::hardware::open_pc_manager_native().is_ok() {
                return Ok(format!(
                    "Izin diberikan. Microsoft PC Manager dibuka — silakan uninstall '{target}' melalui Apps > App management."
                ));
            }
            asus_acpi::open_shell_target("ms-settings:appsfeatures")?;
            Ok(format!(
                "Izin diberikan. Pengaturan Windows Installed Apps dibuka untuk meng-uninstall '{target}' dengan aman."
            ))
        }
        _ => Err(format!("Aksi '{action_type}' belum didukung.")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verify_native_startup_and_task_snapshot() {
        let st = get_startup_status();
        assert!(st.supported);
        let snap = get_task_manager_snapshot();
        assert!(!snap.top_processes.is_empty());
        assert!(snap.system_drive_total_gb.unwrap_or(0.0) > 10.0);
    }

    #[test]
    fn verify_pid_reverification_blocks_reuse_and_protected_processes() {
        let mock_procs = vec![
            ProcessIdentity {
                pid: 4242,
                name: "svchost.exe".to_string(),
                start_time: 1000,
            },
            ProcessIdentity {
                pid: 5555,
                name: "notepad.exe".to_string(),
                start_time: 2000,
            },
        ];

        // PID 4242 was approved as notepad.exe, but now belongs to protected svchost.exe -> MUST REJECT
        assert!(verify_bound_process_identity(&mock_procs, 4242, "notepad", Some(999)).is_err());

        // PID 5555 name matches, but start_time changed (PID reused) -> MUST REJECT
        assert!(verify_bound_process_identity(&mock_procs, 5555, "notepad", Some(1500)).is_err());

        // Protected process target -> MUST REJECT immediately
        assert!(verify_bound_process_identity(&mock_procs, 4242, "explorer", None).is_err());

        // Exact match (PID + name + start_time, non-protected) -> ALLOW
        let ok = verify_bound_process_identity(&mock_procs, 5555, "notepad", Some(2000))
            .expect("exact match should succeed");
        assert_eq!(ok.pid, 5555);
    }

    #[test]
    fn verify_approval_expiration_and_protected_rejection() {
        let mut gate = ApprovalGate::new();

        // Protected process rejected immediately on request
        let blocked = gate.request(
            RequestApprovalInput {
                action_type: "end_process".to_string(),
                title: "Kill explorer".to_string(),
                target: "explorer.exe".to_string(),
                reason: "test".to_string(),
                risk: Some("high".to_string()),
                via_pc_manager: None,
                payload: Some(json!({"processName": "explorer.exe"})),
            },
            None,
        );
        assert_eq!(blocked.status, "rejected");

        // Expired approval rejected on approve()
        let mut req = gate.request(
            RequestApprovalInput {
                action_type: "clean_temp_files".to_string(),
                title: "Clean temp".to_string(),
                target: "%TEMP%".to_string(),
                reason: "test".to_string(),
                risk: Some("high".to_string()),
                via_pc_manager: None,
                payload: Some(json!({"dryRun": true})),
            },
            None,
        );
        assert_eq!(req.status, "pending");
        // Backdate expires_at in memory
        gate.items[0].expires_at = Some((Utc::now() - chrono::Duration::seconds(10)).to_rfc3339());
        let res = gate.approve(&req.id, None).expect("approval found");
        assert_eq!(res.status, "expired");
        req.status = res.status;
        assert_eq!(req.status, "expired");
    }

    #[test]
    fn verify_safe_temp_cleanup_respects_file_age_and_dry_run() {
        let test_dir = std::env::temp_dir().join(format!(
            "omni-safe-temp-test-{}",
            Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        let _ = fs::create_dir_all(&test_dir);
        let fresh_file = test_dir.join("fresh.tmp");
        fs::write(&fresh_file, b"hello fresh").unwrap();

        // With min_age = 3600s, fresh file MUST be skipped (not deleted)
        let stats_keep = clean_temp_dir_safe(&test_dir, 3600, false);
        assert_eq!(stats_keep.removed_files, 0);
        assert_eq!(stats_keep.skipped_recent, 1);
        assert!(fresh_file.exists());

        // With min_age = 0s and dry_run = true, file counted as candidate but NOT deleted
        let stats_dry = clean_temp_dir_safe(&test_dir, 0, true);
        assert_eq!(stats_dry.removed_files, 1);
        assert!(fresh_file.exists());

        // With min_age = 0s and dry_run = false, file IS deleted
        let stats_real = clean_temp_dir_safe(&test_dir, 0, false);
        assert_eq!(stats_real.removed_files, 1);
        assert!(!fresh_file.exists());

        let _ = fs::remove_dir_all(&test_dir);
    }
}
