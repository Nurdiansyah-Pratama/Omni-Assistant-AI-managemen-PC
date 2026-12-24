//! Native ASUS ACPI (`\\.\ATKACPI` DeviceIoControl) + G-Helper 2-Way Sync
//! + MyASUS UWPValue.ini Sync + Companion App Bridge (0 PowerShell spawns!).

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[cfg(windows)]
use windows::core::PCWSTR;
#[cfg(windows)]
use windows::Win32::Foundation::{CloseHandle, GENERIC_READ, GENERIC_WRITE, HANDLE};
#[cfg(windows)]
use windows::Win32::Storage::FileSystem::{
    CreateFileW, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
};
#[cfg(windows)]
use windows::Win32::System::IO::DeviceIoControl;

const IOCTL_ATKACPI: u32 = 0x0022_240C;
const METHOD_DSTS: u32 = 0x5354_5344; // "DSTS"
const METHOD_DEVS: u32 = 0x5356_4544; // "DEVS"

pub const DEV_VIVO_THERMAL_POLICY: u32 = 0x0011_0019;
pub const DEV_BATTERY_LIMIT: u32 = 0x0012_0057;
pub const DEV_FAN_RPM_CPU: u32 = 0x0011_0013;
pub const DEV_FAN_RPM_ALT: u32 = 0x0011_0012;
pub const DEV_TEMP_CPU: u32 = 0x0012_0094;
pub const DEV_FN_LOCK: u32 = 0x0010_0023;

const MYASUS_UWP_INI: &str = r"C:\ProgramData\ASUS\MyASUS\UWPValue.ini";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FanMode {
    Whisper,
    Standard,
    Performance,
}

impl FanMode {
    pub fn from_str_lenient(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "performance" | "turbo" | "full" | "fast" => FanMode::Performance,
            "whisper" | "silent" | "quiet" | "senyap" => FanMode::Whisper,
            _ => FanMode::Standard,
        }
    }

    pub fn label_id(self) -> &'static str {
        match self {
            FanMode::Whisper => "Whisper / Silent",
            FanMode::Standard => "Standard / Balanced",
            FanMode::Performance => "Performance / Turbo",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BatteryMode {
    Full,
    Balanced,
    Lifespan,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GHelperSyncStatus {
    pub installed: bool,
    pub running: bool,
    pub sync_enabled: bool,
    pub exe_path: Option<String>,
    pub config_path: String,
    pub performance_mode: Option<i64>,
    pub charge_limit: Option<i64>,
    pub last_sync_at: Option<String>,
    pub last_sync_direction: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiStudioCameraStatus {
    pub installed: bool,
    pub running: bool,
    pub exe_path: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct GHelperExternalChange {
    pub fan_mode: Option<FanMode>,
    pub battery_mode: Option<BatteryMode>,
}

#[cfg(windows)]
fn open_atkacpi() -> Option<HANDLE> {
    let wide: Vec<u16> = "\\\\.\\ATKACPI\0".encode_utf16().collect();
    unsafe {
        CreateFileW(
            PCWSTR(wide.as_ptr()),
            (GENERIC_READ | GENERIC_WRITE).0,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            None,
            OPEN_EXISTING,
            FILE_ATTRIBUTE_NORMAL,
            None,
        )
        .ok()
    }
}

#[cfg(windows)]
fn call_atkacpi(method_id: u32, args: &[u8]) -> Result<[u8; 16], String> {
    let handle = open_atkacpi().ok_or_else(|| {
        "ASUS System Control Interface (\\\\.\\ATKACPI) tidak ditemukan atau gagal dibuka.".to_string()
    })?;

    let mut in_buf = vec![0u8; 8 + args.len()];
    in_buf[0..4].copy_from_slice(&method_id.to_le_bytes());
    in_buf[4..8].copy_from_slice(&(args.len() as u32).to_le_bytes());
    in_buf[8..].copy_from_slice(args);

    let mut out_buf = [0u8; 16];
    let mut returned: u32 = 0;

    let res = unsafe {
        DeviceIoControl(
            handle,
            IOCTL_ATKACPI,
            Some(in_buf.as_ptr() as *const _),
            in_buf.len() as u32,
            Some(out_buf.as_mut_ptr() as *mut _),
            out_buf.len() as u32,
            Some(&mut returned),
            None,
        )
    };
    unsafe {
        let _ = CloseHandle(handle);
    }

    res.map_err(|e| format!("ATKACPI DeviceIoControl gagal: {e}"))?;
    Ok(out_buf)
}

#[cfg(not(windows))]
fn call_atkacpi(_method_id: u32, _args: &[u8]) -> Result<[u8; 16], String> {
    Err("ATKACPI hanya didukung di Windows.".to_string())
}

pub fn acpi_device_get_raw(device_id: u32) -> Option<u32> {
    let mut args = [0u8; 8];
    args[0..4].copy_from_slice(&device_id.to_le_bytes());
    let out = call_atkacpi(METHOD_DSTS, &args).ok()?;
    let raw = u32::from_le_bytes([out[0], out[1], out[2], out[3]]);
    if raw >= 0x10000 {
        Some(raw & 0xFFFF)
    } else {
        None
    }
}

pub fn acpi_device_set(device_id: u32, value: u32) -> Result<i32, String> {
    let mut args = [0u8; 8];
    args[0..4].copy_from_slice(&device_id.to_le_bytes());
    args[4..8].copy_from_slice(&value.to_le_bytes());
    let out = call_atkacpi(METHOD_DEVS, &args)?;
    let code = i32::from_le_bytes([out[0], out[1], out[2], out[3]]);
    if code == 1 || code == 0 {
        Ok(code)
    } else {
        Err(format!("ASUS ATKACPI menolak perubahan (kode {code})."))
    }
}

pub fn acpi_is_available() -> bool {
    #[cfg(windows)]
    {
        if let Some(h) = open_atkacpi() {
            unsafe {
                let _ = CloseHandle(h);
            }
            return true;
        }
        false
    }
    #[cfg(not(windows))]
    {
        false
    }
}

pub fn read_acpi_fan_mode() -> Option<FanMode> {
    match acpi_device_get_raw(DEV_VIVO_THERMAL_POLICY)? {
        2 => Some(FanMode::Performance),
        1 => Some(FanMode::Whisper),
        0 => Some(FanMode::Standard),
        _ => None,
    }
}

pub fn read_acpi_fn_lock() -> Option<bool> {
    acpi_device_get_raw(DEV_FN_LOCK).map(|v| v != 0)
}

pub fn set_acpi_fn_lock(locked: bool) -> Result<(), String> {
    acpi_device_set(DEV_FN_LOCK, if locked { 1 } else { 0 })?;
    Ok(())
}

pub fn read_acpi_battery_mode() -> Option<BatteryMode> {
    let val = acpi_device_get_raw(DEV_BATTERY_LIMIT)?;
    if val <= 65 && val >= 40 {
        Some(BatteryMode::Lifespan)
    } else if val <= 85 && val > 65 {
        Some(BatteryMode::Balanced)
    } else if val >= 95 && val <= 100 {
        Some(BatteryMode::Full)
    } else {
        None
    }
}

pub fn read_acpi_cpu_temp_c() -> Option<f32> {
    let v = acpi_device_get_raw(DEV_TEMP_CPU)?;
    if (20..=115).contains(&v) {
        Some(v as f32)
    } else {
        None
    }
}

pub fn read_acpi_fan_rpm() -> Option<(f32, String)> {
    for dev in [DEV_FAN_RPM_CPU, DEV_FAN_RPM_ALT] {
        if let Some(units) = acpi_device_get_raw(dev) {
            let rpm = units * 100;
            if (100..=15_000).contains(&rpm) {
                return Some((rpm as f32, "ASUS ATKACPI Native".to_string()));
            }
        }
    }
    if let Some(rpm) = read_myasus_log_fan_rpm() {
        return Some((rpm, "MyASUS Telemetry Log".to_string()));
    }
    None
}

fn read_myasus_log_fan_rpm() -> Option<f32> {
    let local_app_data = std::env::var("LOCALAPPDATA").ok()?;
    let log_dir = PathBuf::from(local_app_data)
        .join("Packages")
        .join("B9ECED6F.ASUSPCAssistant_qmba6cd70vzyy")
        .join("LocalState")
        .join("log");
    let entries = fs::read_dir(log_dir).ok()?;
    let latest = entries
        .flatten()
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            if !meta.is_file() {
                return None;
            }
            let modified = meta.modified().ok()?;
            Some((e.path(), modified))
        })
        .max_by_key(|(_, m)| *m)?;

    // Ignore stale logs older than 3 minutes
    if latest.1.elapsed().ok()?.as_secs() > 180 {
        return None;
    }

    let bytes = fs::read(latest.0).ok()?;
    let slice = if bytes.len() > 65_536 {
        &bytes[bytes.len() - 65_536..]
    } else {
        &bytes
    };
    let text = String::from_utf8_lossy(slice);
    // Find last occurrence of "FanIndex = 0, RPM = <num>"
    let needle = "FanIndex";
    let mut found: Option<f32> = None;
    for line in text.lines() {
        if line.contains(needle) && line.contains("RPM") {
            if let Some(idx) = line.rfind("RPM") {
                let tail = &line[idx + 3..];
                let digits: String = tail
                    .chars()
                    .skip_while(|c| !c.is_ascii_digit())
                    .take_while(|c| c.is_ascii_digit())
                    .collect();
                if let Ok(rpm) = digits.parse::<f32>() {
                    if (0.0..=20_000.0).contains(&rpm) {
                        found = Some(rpm);
                    }
                }
            }
        }
    }
    found
}

pub fn set_acpi_fan_mode(mode: FanMode) -> Result<(), String> {
    let val = match mode {
        FanMode::Performance => 2,
        FanMode::Whisper => 1,
        FanMode::Standard => 0,
    };
    acpi_device_set(DEV_VIVO_THERMAL_POLICY, val)?;
    Ok(())
}

pub fn set_acpi_battery_mode(mode: BatteryMode) -> Result<(), String> {
    let val = match mode {
        BatteryMode::Lifespan => 60,
        BatteryMode::Balanced => 80,
        BatteryMode::Full => 100,
    };
    acpi_device_set(DEV_BATTERY_LIMIT, val)?;
    Ok(())
}

pub fn read_acpi_battery_limit() -> Option<u32> {
    let val = acpi_device_get_raw(DEV_BATTERY_LIMIT)?;
    if (40..=100).contains(&val) {
        Some(val)
    } else {
        None
    }
}

pub fn set_acpi_battery_limit(limit: u32) -> Result<u32, String> {
    let clamped = limit.clamp(40, 100);
    acpi_device_set(DEV_BATTERY_LIMIT, clamped)?;
    Ok(clamped)
}

/* ============================================================================
 * G-Helper 2-Way Config Sync & MyASUS UWPValue.ini Sync
 * ============================================================================ */

pub fn ghelper_config_path() -> PathBuf {
    let appdata = std::env::var("APPDATA").unwrap_or_else(|_| ".".to_string());
    PathBuf::from(appdata).join("GHelper").join("config.json")
}

pub fn find_ghelper_exe() -> Option<PathBuf> {
    let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let profile = std::env::var("USERPROFILE").unwrap_or_default();
    let candidates = [
        PathBuf::from(&local).join("Programs").join("GHelper").join("GHelper.exe"),
        PathBuf::from(&local).join("GHelper").join("GHelper.exe"),
        PathBuf::from(r"C:\Program Files\GHelper\GHelper.exe"),
        PathBuf::from(r"C:\Tools\GHelper\GHelper.exe"),
        PathBuf::from(&profile).join("Desktop").join("GHelper.exe"),
    ];
    candidates.into_iter().find(|p| p.exists())
}

pub fn find_ai_studio_camera_exe() -> Option<PathBuf> {
    let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let profile = std::env::var("USERPROFILE").unwrap_or_default();
    let candidates = [
        PathBuf::from(&profile)
            .join(".gemini")
            .join("antigravity")
            .join("scratch")
            .join("ai-studio-camera-native")
            .join("dist")
            .join("AI_Studio_Camera.exe"),
        PathBuf::from(&local)
            .join("Programs")
            .join("AI_Studio_Camera")
            .join("AI_Studio_Camera.exe"),
        PathBuf::from(r"D:\Github\AI-Studio-Camera\dist\AI_Studio_Camera.exe"),
        PathBuf::from(&profile).join("Desktop").join("AI_Studio_Camera.exe"),
    ];
    candidates.into_iter().find(|p| p.exists())
}

/// Verified mapping against seerge/g-helper `AsusACPI.cs`:
///   G-Helper config.json `performance_mode`: 0=Balanced, 1=Turbo/Performance, 2=Silent/Whisper
pub fn ghelper_perf_to_fan(perf: i64) -> Option<FanMode> {
    match perf {
        1 | 3 => Some(FanMode::Performance),
        2 => Some(FanMode::Whisper),
        0 => Some(FanMode::Standard),
        _ => None,
    }
}

pub fn fan_to_ghelper_perf(mode: FanMode) -> i64 {
    match mode {
        FanMode::Performance => 1,
        FanMode::Whisper => 2,
        FanMode::Standard => 0,
    }
}

pub fn ghelper_battery_to_mode(limit: Option<i64>, charge_full: Option<i64>) -> Option<BatteryMode> {
    if charge_full == Some(1) {
        return Some(BatteryMode::Full);
    }
    let lim = limit?;
    if lim <= 0 {
        return None;
    }
    if lim <= 65 {
        Some(BatteryMode::Lifespan)
    } else if lim <= 85 {
        Some(BatteryMode::Balanced)
    } else {
        Some(BatteryMode::Full)
    }
}

pub fn battery_to_ghelper_limit(mode: BatteryMode) -> i64 {
    match mode {
        BatteryMode::Lifespan => 60,
        BatteryMode::Balanced => 80,
        BatteryMode::Full => 100,
    }
}

pub struct GHelperSyncTracker {
    pub last_mtime_ms: u128,
    pub ignore_until_ms: u128,
    pub last_perf: Option<i64>,
    pub last_limit: Option<i64>,
    pub last_charge_full: Option<i64>,
    pub last_sync_at: Option<String>,
    pub last_sync_direction: Option<String>,
}

impl Default for GHelperSyncTracker {
    fn default() -> Self {
        let mut tracker = Self {
            last_mtime_ms: 0,
            ignore_until_ms: 0,
            last_perf: None,
            last_limit: None,
            last_charge_full: None,
            last_sync_at: None,
            last_sync_direction: None,
        };
        tracker.prime_baseline();
        tracker
    }
}

fn now_epoch_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

fn file_mtime_ms(path: &Path) -> u128 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

impl GHelperSyncTracker {
    pub fn prime_baseline(&mut self) {
        let path = ghelper_config_path();
        if let Some(cfg) = read_ghelper_json(&path) {
            self.last_perf = cfg.get("performance_mode").and_then(|v| v.as_i64());
            self.last_limit = cfg.get("charge_limit").and_then(|v| v.as_i64());
            self.last_charge_full = cfg.get("charge_full").and_then(|v| v.as_i64());
            self.last_mtime_ms = file_mtime_ms(&path);
        }
    }

    pub fn sync_to_ghelper(
        &mut self,
        fan: Option<FanMode>,
        battery: Option<BatteryMode>,
        refresh_hz: Option<u32>,
    ) -> bool {
        let path = ghelper_config_path();
        if !path.exists() {
            return false;
        }
        let mut cfg = match read_ghelper_json(&path) {
            Some(Value::Object(map)) => map,
            _ => return false,
        };

        let mut modified = false;
        if let Some(fm) = fan {
            let target = fan_to_ghelper_perf(fm);
            if cfg.get("performance_mode").and_then(|v| v.as_i64()) != Some(target) {
                cfg.insert("performance_mode".to_string(), Value::from(target));
                modified = true;
            }
            self.last_perf = Some(target);
        }

        if let Some(bm) = battery {
            let target = battery_to_ghelper_limit(bm);
            if cfg.get("charge_limit").and_then(|v| v.as_i64()) != Some(target) {
                cfg.insert("charge_limit".to_string(), Value::from(target));
                modified = true;
            }
            if cfg.get("charge_full").and_then(|v| v.as_i64()).unwrap_or(0) != 0 {
                cfg.insert("charge_full".to_string(), Value::from(0));
                modified = true;
            }
            self.last_limit = Some(target);
            self.last_charge_full = Some(0);
        }

        if let Some(hz) = refresh_hz {
            if hz >= 30 && cfg.get("frequency").and_then(|v| v.as_i64()) != Some(hz as i64) {
                cfg.insert("frequency".to_string(), Value::from(hz as i64));
                modified = true;
            }
        }

        if !modified {
            return true;
        }

        self.ignore_until_ms = now_epoch_ms() + 2_500;
        if let Ok(serialized) = serde_json::to_string_pretty(&Value::Object(cfg)) {
            if fs::write(&path, serialized).is_ok() {
                self.last_mtime_ms = file_mtime_ms(&path);
                self.last_sync_at = Some(chrono::Utc::now().to_rfc3339());
                self.last_sync_direction = Some("omni->ghelper".to_string());
                return true;
            }
        }
        false
    }

    pub fn poll_external_change(&mut self) -> Option<GHelperExternalChange> {
        if now_epoch_ms() < self.ignore_until_ms {
            return None;
        }
        let path = ghelper_config_path();
        if !path.exists() {
            return None;
        }
        let mtime = file_mtime_ms(&path);
        if self.last_mtime_ms > 0 && mtime == self.last_mtime_ms {
            return None;
        }
        self.last_mtime_ms = mtime;

        let cfg = read_ghelper_json(&path)?;
        let perf = cfg.get("performance_mode").and_then(|v| v.as_i64());
        let limit = cfg.get("charge_limit").and_then(|v| v.as_i64());
        let charge_full = cfg.get("charge_full").and_then(|v| v.as_i64());

        let mut diff = GHelperExternalChange::default();
        let mut changed = false;

        if let (Some(p), Some(prev_p)) = (perf, self.last_perf) {
            if p != prev_p {
                if let Some(mapped) = ghelper_perf_to_fan(p) {
                    diff.fan_mode = Some(mapped);
                    changed = true;
                }
            }
        }
        if perf.is_some() {
            self.last_perf = perf;
        }

        let lim_changed = limit.is_some() && self.last_limit.is_some() && limit != self.last_limit;
        let full_changed = charge_full.is_some()
            && self.last_charge_full.is_some()
            && charge_full != self.last_charge_full;
        if lim_changed || full_changed {
            if let Some(mapped) = ghelper_battery_to_mode(limit, charge_full) {
                diff.battery_mode = Some(mapped);
                changed = true;
            }
        }
        if limit.is_some() {
            self.last_limit = limit;
        }
        if charge_full.is_some() {
            self.last_charge_full = charge_full;
        }

        if changed {
            self.last_sync_at = Some(chrono::Utc::now().to_rfc3339());
            self.last_sync_direction = Some("ghelper->omni".to_string());
            Some(diff)
        } else {
            None
        }
    }

    pub fn build_status(&self, sync_enabled: bool, running: bool) -> GHelperSyncStatus {
        let exe = find_ghelper_exe();
        let cfg_path = ghelper_config_path();
        let cfg = read_ghelper_json(&cfg_path);
        let perf = cfg.as_ref().and_then(|c| c.get("performance_mode")).and_then(|v| v.as_i64());
        let limit = cfg.as_ref().and_then(|c| {
            if c.get("charge_full").and_then(|v| v.as_i64()) == Some(1) {
                Some(100)
            } else {
                c.get("charge_limit").and_then(|v| v.as_i64())
            }
        });
        GHelperSyncStatus {
            installed: exe.is_some() || cfg.is_some(),
            running,
            sync_enabled,
            exe_path: exe.map(|p| p.to_string_lossy().to_string()),
            config_path: cfg_path.to_string_lossy().to_string(),
            performance_mode: perf,
            charge_limit: limit,
            last_sync_at: self.last_sync_at.clone(),
            last_sync_direction: self.last_sync_direction.clone(),
        }
    }
}

fn read_ghelper_json(path: &Path) -> Option<Value> {
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

/// Best-effort sync of MyASUS UWPValue.ini (succeeds when elevated; ignored silently otherwise).
pub fn sync_myasus_ini(fan: Option<FanMode>, battery: Option<BatteryMode>) {
    let Ok(mut content) = fs::read_to_string(MYASUS_UWP_INI) else {
        return;
    };
    let mut changed = false;

    if let Some(fm) = fan {
        let val = match fm {
            FanMode::Performance => "2",
            FanMode::Whisper => "1",
            FanMode::Standard => "0",
        };
        if replace_ini_section_value(&mut content, "[FanProfile]", val) {
            changed = true;
        }
    }
    if let Some(bm) = battery {
        let val = match bm {
            BatteryMode::Lifespan => "60",
            BatteryMode::Balanced => "80",
            BatteryMode::Full => "100",
        };
        if replace_ini_section_value(&mut content, "[BatteryHealthCharging]", val) {
            changed = true;
        }
    }
    if changed {
        let _ = fs::write(MYASUS_UWP_INI, content);
    }
}

fn replace_ini_section_value(content: &mut String, section: &str, new_val: &str) -> bool {
    let mut in_section = false;
    let mut changed = false;
    let mut out_lines: Vec<String> = Vec::new();
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') {
            in_section = trimmed.eq_ignore_ascii_case(section);
            out_lines.push(line.to_string());
        } else if in_section && trimmed.to_ascii_lowercase().starts_with("value=") {
            let replacement = format!("value={new_val}");
            if trimmed != replacement {
                changed = true;
            }
            out_lines.push(replacement);
        } else {
            out_lines.push(line.to_string());
        }
    }
    if changed {
        *content = out_lines.join("\r\n");
    }
    changed
}

pub fn launch_exe_detached(exe: &Path) -> Result<(), String> {
    let mut cmd = Command::new(exe);
    if let Some(dir) = exe.parent() {
        cmd.current_dir(dir);
    }
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("Gagal membuka {}: {e}", exe.display()))
}

pub fn open_shell_target(target: &str) -> Result<(), String> {
    Command::new("explorer.exe")
        .arg(target)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Gagal membuka {target}: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verify_ghelper_mode_mappings() {
        assert_eq!(ghelper_perf_to_fan(0), Some(FanMode::Standard));
        assert_eq!(ghelper_perf_to_fan(1), Some(FanMode::Performance));
        assert_eq!(ghelper_perf_to_fan(2), Some(FanMode::Whisper));
        assert_eq!(fan_to_ghelper_perf(FanMode::Performance), 1);
        assert_eq!(fan_to_ghelper_perf(FanMode::Whisper), 2);
        assert_eq!(fan_to_ghelper_perf(FanMode::Standard), 0);

        assert_eq!(ghelper_battery_to_mode(Some(80), Some(0)), Some(BatteryMode::Balanced));
        assert_eq!(ghelper_battery_to_mode(Some(60), Some(0)), Some(BatteryMode::Lifespan));
        assert_eq!(ghelper_battery_to_mode(Some(80), Some(1)), Some(BatteryMode::Full));
        assert_eq!(battery_to_ghelper_limit(BatteryMode::Balanced), 80);
    }
}
