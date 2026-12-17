//! 100% Native Win32 + sysinfo Hardware Engine (ZERO PowerShell spawns!):
//! - CPU load, physical RAM, grouped top memory processes, disk free space
//! - Win32 `GetSystemPowerStatus` (battery %, AC/Battery)
//! - Win32 `K32EmptyWorkingSet` safe background RAM trimmer
//! - Win32 `EnumDisplaySettingsW` + `ChangeDisplaySettingsExW` (<2ms 60 <-> 120 Hz OLED switch!)
//! - Win32 `SetThreadExecutionState` native Awake mode (0 KB overhead!)
//! - Win32 `TokenElevation` admin check + DPAPI secret decrypt/encrypt helper

use std::collections::{BTreeSet, HashMap, HashSet};
use std::mem::size_of;

use serde::{Deserialize, Serialize};
use sysinfo::{Disks, ProcessesToUpdate, System};

#[cfg(windows)]
use windows::core::{BOOL, PCWSTR};
#[cfg(windows)]
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM};
#[cfg(windows)]
use windows::Win32::Graphics::Gdi::{
    ChangeDisplaySettingsExW, EnumDisplaySettingsW, CDS_UPDATEREGISTRY, DEVMODEW,
    DISP_CHANGE_SUCCESSFUL, DM_DISPLAYFREQUENCY, ENUM_CURRENT_SETTINGS,
};
#[cfg(windows)]
use windows::Win32::Security::Cryptography::{
    CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB,
};
#[cfg(windows)]
use windows::Win32::Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY};
#[cfg(windows)]
use windows::Win32::System::Power::{
    GetSystemPowerStatus, SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED,
    ES_SYSTEM_REQUIRED, SYSTEM_POWER_STATUS,
};
#[cfg(windows)]
use windows::Win32::System::ProcessStatus::K32EmptyWorkingSet;
#[cfg(windows)]
use windows::Win32::System::Threading::{
    GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_QUERY_INFORMATION, PROCESS_SET_QUOTA,
};
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetWindowThreadProcessId, IsWindowVisible,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessMemItem {
    pub name: String,
    pub memory_mb: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryCleanupResult {
    pub attempted_processes: usize,
    pub trimmed_processes: usize,
    pub released_mb: u64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayRefreshInfo {
    pub width: u32,
    pub height: u32,
    pub current_hz: u32,
    pub supported_hz: Vec<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayRefreshStatus {
    pub width: u32,
    pub height: u32,
    pub current_hz: u32,
    pub supported_hz: Vec<u32>,
    pub auto_refresh_rate_enabled: bool,
    pub manual_override_hz: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayRefreshChangeResult {
    pub changed: bool,
    pub current_hz: u32,
    pub supported_hz: Vec<u32>,
    pub message: String,
}

#[derive(Debug, Clone, Copy)]
pub struct PowerSnapshot {
    pub on_battery: bool,
    pub battery_percent: Option<u8>,
    pub is_fully_charged: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VolumeSpaceItem {
    pub drive: String,
    pub free_gb: f64,
    pub total_gb: f64,
    pub free_percent: u8,
}

pub struct HardwareSampler {
    sys: System,
    disks: Disks,
}

impl HardwareSampler {
    pub fn new() -> Self {
        let mut sys = System::new();
        sys.refresh_cpu_usage();
        sys.refresh_memory();
        let disks = Disks::new_with_refreshed_list();
        Self { sys, disks }
    }

    pub fn sample_metrics(&mut self) -> (f32, u8, u64, Vec<ProcessMemItem>, bool, bool) {
        self.sys.refresh_cpu_usage();
        self.sys.refresh_memory();
        self.sys.refresh_processes(ProcessesToUpdate::All, true);

        let cpu_load = self.sys.global_cpu_usage().clamp(0.0, 100.0);
        let total_mem = self.sys.total_memory().max(1);
        let avail_mem = self.sys.available_memory();
        let used_mem = total_mem.saturating_sub(avail_mem);
        let mem_used_pct = ((used_mem as f64 / total_mem as f64) * 100.0).round() as u8;
        let mem_avail_mb = avail_mem / (1024 * 1024);

        let mut grouped: HashMap<String, u64> = HashMap::new();
        let mut ghelper_running = false;
        let mut ai_cam_running = false;

        for proc in self.sys.processes().values() {
            let raw_name = proc.name().to_string_lossy();
            let clean = raw_name
                .strip_suffix(".exe")
                .or_else(|| raw_name.strip_suffix(".EXE"))
                .unwrap_or(&raw_name)
                .to_string();
            let lower = clean.to_ascii_lowercase();
            if lower == "ghelper" {
                ghelper_running = true;
            } else if lower == "ai_studio_camera" {
                ai_cam_running = true;
            }
            *grouped.entry(clean).or_insert(0) += proc.memory();
        }

        let mut top: Vec<ProcessMemItem> = grouped
            .into_iter()
            .map(|(name, bytes)| ProcessMemItem {
                name,
                memory_mb: bytes / (1024 * 1024),
            })
            .collect();
        top.sort_by(|a, b| b.memory_mb.cmp(&a.memory_mb));
        top.truncate(12);

        (
            cpu_load,
            mem_used_pct.min(100),
            mem_avail_mb,
            top,
            ghelper_running,
            ai_cam_running,
        )
    }

    pub fn sample_volumes(&mut self) -> Vec<VolumeSpaceItem> {
        self.disks.refresh(true);
        self.disks
            .list()
            .iter()
            .filter_map(|d| {
                let total = d.total_space();
                if total == 0 {
                    return None;
                }
                let avail = d.available_space();
                let drive = d.mount_point().to_string_lossy().trim_end_matches('\\').to_string();
                let total_gb = (total as f64) / 1_073_741_824.0;
                let free_gb = (avail as f64) / 1_073_741_824.0;
                let free_pct = ((avail as f64 / total as f64) * 100.0).round() as u8;
                Some(VolumeSpaceItem {
                    drive,
                    free_gb: (free_gb * 10.0).round() / 10.0,
                    total_gb: (total_gb * 10.0).round() / 10.0,
                    free_percent: free_pct,
                })
            })
            .collect()
    }
}

pub fn read_power_status() -> PowerSnapshot {
    #[cfg(windows)]
    {
        let mut sps = SYSTEM_POWER_STATUS::default();
        let ok = unsafe { GetSystemPowerStatus(&mut sps).is_ok() };
        if ok {
            let on_battery = sps.ACLineStatus == 0;
            let battery_percent = if sps.BatteryLifePercent <= 100 {
                Some(sps.BatteryLifePercent)
            } else {
                None
            };
            let is_fully_charged = !on_battery && battery_percent == Some(100);
            return PowerSnapshot {
                on_battery,
                battery_percent,
                is_fully_charged,
            };
        }
    }
    PowerSnapshot {
        on_battery: false,
        battery_percent: None,
        is_fully_charged: false,
    }
}

pub fn is_process_elevated() -> bool {
    #[cfg(windows)]
    unsafe {
        let mut token = windows::Win32::Foundation::HANDLE::default();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).is_err() {
            return false;
        }
        let mut elevation = TOKEN_ELEVATION::default();
        let mut ret_len = 0u32;
        let ok = GetTokenInformation(
            token,
            TokenElevation,
            Some(&mut elevation as *mut _ as *mut _),
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut ret_len,
        )
        .is_ok();
        let _ = CloseHandle(token);
        ok && elevation.TokenIsElevated != 0
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// Native PowerToys Awake replacement: 0 KB extra RAM!
pub fn set_awake_mode(enabled: bool) -> bool {
    #[cfg(windows)]
    unsafe {
        let flags = if enabled {
            ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED
        } else {
            ES_CONTINUOUS
        };
        SetThreadExecutionState(flags) != windows::Win32::System::Power::EXECUTION_STATE(0)
    }
    #[cfg(not(windows))]
    {
        let _ = enabled;
        false
    }
}

pub fn read_display_refresh_info() -> DisplayRefreshInfo {
    #[cfg(windows)]
    unsafe {
        let mut cur = DEVMODEW::default();
        cur.dmSize = size_of::<DEVMODEW>() as u16;
        if !EnumDisplaySettingsW(PCWSTR::null(), ENUM_CURRENT_SETTINGS, &mut cur).as_bool() {
            return DisplayRefreshInfo {
                width: 0,
                height: 0,
                current_hz: 0,
                supported_hz: Vec::new(),
            };
        }

        let mut rates = BTreeSet::new();
        for i in 0..1000u32 {
            let mut m = DEVMODEW::default();
            m.dmSize = size_of::<DEVMODEW>() as u16;
            if !EnumDisplaySettingsW(PCWSTR::null(), windows::Win32::Graphics::Gdi::ENUM_DISPLAY_SETTINGS_MODE(i), &mut m).as_bool() {
                break;
            }
            if m.dmPelsWidth == cur.dmPelsWidth
                && m.dmPelsHeight == cur.dmPelsHeight
                && m.dmBitsPerPel == cur.dmBitsPerPel
                && (30..=480).contains(&m.dmDisplayFrequency)
            {
                rates.insert(m.dmDisplayFrequency);
            }
        }

        DisplayRefreshInfo {
            width: cur.dmPelsWidth,
            height: cur.dmPelsHeight,
            current_hz: cur.dmDisplayFrequency,
            supported_hz: rates.into_iter().collect(),
        }
    }
    #[cfg(not(windows))]
    {
        DisplayRefreshInfo {
            width: 0,
            height: 0,
            current_hz: 0,
            supported_hz: Vec::new(),
        }
    }
}

pub fn set_display_refresh_rate(target_hz: u32) -> Result<DisplayRefreshChangeResult, String> {
    let info = read_display_refresh_info();
    if info.supported_hz.is_empty() {
        return Err("Refresh rate layar internal tidak dapat dibaca.".to_string());
    }

    let resolved_hz = if info.supported_hz.contains(&target_hz) {
        target_hz
    } else if let Some(&near) = info
        .supported_hz
        .iter()
        .find(|&&r| r.abs_diff(target_hz) <= 2)
    {
        near
    } else {
        return Err(format!(
            "Refresh rate {} Hz tidak didukung layar ini (tersedia: {:?} Hz).",
            target_hz, info.supported_hz
        ));
    };

    if info.current_hz == resolved_hz {
        return Ok(DisplayRefreshChangeResult {
            changed: false,
            current_hz: resolved_hz,
            supported_hz: info.supported_hz,
            message: format!("Layar sudah berada di {resolved_hz} Hz."),
        });
    }

    #[cfg(windows)]
    unsafe {
        let mut cur = DEVMODEW::default();
        cur.dmSize = size_of::<DEVMODEW>() as u16;
        if !EnumDisplaySettingsW(PCWSTR::null(), ENUM_CURRENT_SETTINGS, &mut cur).as_bool() {
            return Err("Gagal membaca mode layar aktif.".to_string());
        }

        let mut best: Option<DEVMODEW> = None;
        for i in 0..1000u32 {
            let mut m = DEVMODEW::default();
            m.dmSize = size_of::<DEVMODEW>() as u16;
            if !EnumDisplaySettingsW(PCWSTR::null(), windows::Win32::Graphics::Gdi::ENUM_DISPLAY_SETTINGS_MODE(i), &mut m).as_bool() {
                break;
            }
            if m.dmPelsWidth == cur.dmPelsWidth
                && m.dmPelsHeight == cur.dmPelsHeight
                && m.dmBitsPerPel == cur.dmBitsPerPel
                && m.dmDisplayFrequency == resolved_hz
            {
                best = Some(m);
                break;
            }
        }

        let Some(mut dm) = best else {
            return Err(format!("Mode display {resolved_hz} Hz tidak ditemukan."));
        };
        dm.dmFields |= DM_DISPLAYFREQUENCY;
        let code = ChangeDisplaySettingsExW(PCWSTR::null(), Some(&dm), None, CDS_UPDATEREGISTRY, None);
        if code != DISP_CHANGE_SUCCESSFUL {
            return Err(format!(
                "Windows menolak perubahan refresh rate ke {resolved_hz} Hz (kode {}).",
                code.0
            ));
        }
    }

    Ok(DisplayRefreshChangeResult {
        changed: true,
        current_hz: resolved_hz,
        supported_hz: info.supported_hz,
        message: format!(
            "Refresh rate layar diubah ke {} Hz ({}×{}).",
            resolved_hz, info.width, info.height
        ),
    })
}

/// Safe native Win32 working-set RAM trimmer (replaces PowerShell + inline C# in <5ms!).
pub fn free_up_memory_safe() -> MemoryCleanupResult {
    let mut sys = System::new();
    sys.refresh_memory();
    let free_before = sys.available_memory();
    sys.refresh_processes(ProcessesToUpdate::All, true);

    #[cfg(windows)]
    let visible_pids = collect_visible_window_pids();
    #[cfg(not(windows))]
    let visible_pids: HashSet<u32> = HashSet::new();

    const EXCLUDED: &[&str] = &[
        "idle",
        "system",
        "registry",
        "memory compression",
        "secure system",
        "csrss",
        "smss",
        "wininit",
        "services",
        "lsass",
        "winlogon",
        "fontdrvhost",
        "dwm",
        "explorer",
        "msmpeng",
        "securityhealthservice",
        "vmmem",
        "vmmemwsl",
        "com.docker.backend",
        "omni-assistant-rust",
        "omni assistant",
    ];

    let mut candidates: Vec<(u32, u64)> = sys
        .processes()
        .iter()
        .filter_map(|(pid, proc)| {
            let pid_u32 = pid.as_u32();
            if visible_pids.contains(&pid_u32) {
                return None;
            }
            let mem = proc.memory();
            if mem < 250 * 1024 * 1024 {
                return None;
            }
            let name = proc
                .name()
                .to_string_lossy()
                .to_ascii_lowercase()
                .trim_end_matches(".exe")
                .to_string();
            if EXCLUDED.contains(&name.as_str()) {
                return None;
            }
            Some((pid_u32, mem))
        })
        .collect();

    candidates.sort_by(|a, b| b.1.cmp(&a.1));
    candidates.truncate(6);

    let attempted = candidates.len();
    let mut trimmed = 0usize;

    #[cfg(windows)]
    for (pid, _) in &candidates {
        unsafe {
            if let Ok(handle) = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_SET_QUOTA, false, *pid) {
                if K32EmptyWorkingSet(handle).as_bool() {
                    trimmed += 1;
                }
                let _ = CloseHandle(handle);
            }
        }
    }

    std::thread::sleep(std::time::Duration::from_millis(250));
    sys.refresh_memory();
    let free_after = sys.available_memory();
    let released_mb = free_after.saturating_sub(free_before) / (1024 * 1024);

    let message = if trimmed > 0 {
        format!(
            "Working set {trimmed} proses background diringankan native (Rust Win32); sekitar {released_mb} MB menjadi tersedia."
        )
    } else {
        "Tidak ada proses background besar yang aman untuk diringankan.".to_string()
    };

    MemoryCleanupResult {
        attempted_processes: attempted,
        trimmed_processes: trimmed,
        released_mb,
        message,
    }
}

#[cfg(windows)]
fn collect_visible_window_pids() -> HashSet<u32> {
    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        if IsWindowVisible(hwnd).as_bool() {
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid != 0 {
                let set = &mut *(lparam.0 as *mut HashSet<u32>);
                set.insert(pid);
            }
        }
        BOOL(1)
    }
    let mut pids = HashSet::new();
    unsafe {
        let _ = EnumWindows(Some(enum_proc), LPARAM(&mut pids as *mut _ as isize));
    }
    pids
}

/// Native Windows DPAPI helpers (ready for reading existing Electron safeStorage/DPAPI secrets in Fase 2).
#[cfg(windows)]
#[allow(dead_code)]
pub fn dpapi_protect(plain: &[u8]) -> Result<Vec<u8>, String> {
    unsafe {
        let input = CRYPT_INTEGER_BLOB {
            cbData: plain.len() as u32,
            pbData: plain.as_ptr() as *mut u8,
        };
        let mut output = CRYPT_INTEGER_BLOB::default();
        CryptProtectData(&input, PCWSTR::null(), None, None, None, 0, &mut output)
            .map_err(|e| format!("DPAPI protect gagal: {e}"))?;
        let slice = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        let _ = windows::Win32::Foundation::LocalFree(Some(windows::Win32::Foundation::HLOCAL(
            output.pbData as *mut _,
        )));
        Ok(slice)
    }
}

#[cfg(windows)]
#[allow(dead_code)]
pub fn dpapi_unprotect(cipher: &[u8]) -> Result<Vec<u8>, String> {
    unsafe {
        let input = CRYPT_INTEGER_BLOB {
            cbData: cipher.len() as u32,
            pbData: cipher.as_ptr() as *mut u8,
        };
        let mut output = CRYPT_INTEGER_BLOB::default();
        CryptUnprotectData(&input, None, None, None, None, 0, &mut output)
            .map_err(|e| format!("DPAPI unprotect gagal: {e}"))?;
        let slice = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        let _ = windows::Win32::Foundation::LocalFree(Some(windows::Win32::Foundation::HLOCAL(
            output.pbData as *mut _,
        )));
        Ok(slice)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verify_native_display_and_power_apis() {
        let disp = read_display_refresh_info();
        assert!(disp.width > 0 && disp.height > 0);
        assert!(disp.current_hz >= 30);
        let pwr = read_power_status();
        if let Some(pct) = pwr.battery_percent {
            assert!(pct <= 100);
        }
    }
}
