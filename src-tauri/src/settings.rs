//! Shared state, settings persistence (100% compatible with Electron %APPDATA%\omni-assistant),
//! workload classifier, and autonomous control loop in pure Rust.

use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::asus_acpi::{
    self, AiStudioCameraStatus, BatteryMode, FanMode, GHelperSyncStatus, GHelperSyncTracker,
};
use crate::hardware::{
    self, DisplayRefreshStatus, HardwareSampler, MemoryCleanupResult, ProcessMemItem,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AutomationSettings {
    pub enabled: bool,
    pub adaptive_fan_by_workload: bool,
    pub hot_temperature: u32,
    pub normal_temperature: u32,
    pub auto_battery_protection_enabled: bool,
    pub battery_full_hold_minutes: u32,
    pub battery_balanced_on_heavy_load: bool,
    pub heavy_load_app_threshold: u32,
    pub memory_warning_percent: u32,
    pub memory_cleanup_enabled: bool,
    pub check_interval_seconds: u32,
    pub samsung_automation_enabled: bool,
    pub samsung_performance_notifications_enabled: bool,
    pub samsung_high_load_percent: u32,
    pub samsung_idle_load_percent: u32,
    pub samsung_max_performance_temperature: u32,
    pub ghelper_sync_enabled: bool,
    pub auto_refresh_rate_enabled: bool,
    pub awake_enabled: bool,
}

impl Default for AutomationSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            adaptive_fan_by_workload: true,
            hot_temperature: 82,
            normal_temperature: 68,
            auto_battery_protection_enabled: true,
            battery_full_hold_minutes: 0,
            battery_balanced_on_heavy_load: true,
            heavy_load_app_threshold: 4,
            memory_warning_percent: 90,
            memory_cleanup_enabled: true,
            check_interval_seconds: 20,
            samsung_automation_enabled: false,
            samsung_performance_notifications_enabled: false,
            samsung_high_load_percent: 65,
            samsung_idle_load_percent: 5,
            samsung_max_performance_temperature: 65,
            ghelper_sync_enabled: true,
            auto_refresh_rate_enabled: true,
            awake_enabled: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverrideBadge {
    pub mode: String,
    pub remaining_minutes: u32,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveOverrides {
    pub fan: Option<OverrideBadge>,
    pub battery: Option<OverrideBadge>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SamsungMagicianStatus {
    pub installed: bool,
    pub service_running: bool,
    pub drive_name: Option<String>,
    pub temperature_celsius: Option<f32>,
    pub warning_temperature_celsius: Option<f32>,
    pub activity_percent: Option<f32>,
    pub read_bytes_per_second: Option<u64>,
    pub write_bytes_per_second: Option<u64>,
    pub current_mode: String,
    pub recommended_mode: String,
    pub recommendation_reason: String,
    pub automatic_enabled: bool,
    pub restart_may_be_required: bool,
    pub performance_advisory: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemStatus {
    pub temperature_celsius: Option<f32>,
    pub temperature_source: String,
    pub hardware_monitor_connected: bool,
    pub cpu_load_percent: Option<f32>,
    pub gpu_name: Option<String>,
    pub gpu_temperature_celsius: Option<f32>,
    pub gpu_load_percent: Option<f32>,
    pub gpu_shared_memory_used_mb: Option<u64>,
    pub gpu_shared_memory_total_mb: Option<u64>,
    pub fan_rpm: Option<f32>,
    pub fan_source: String,
    pub memory_used_percent: u8,
    pub memory_available_mb: u64,
    pub on_battery: bool,
    pub battery_percent: Option<u8>,
    pub fan_mode: FanMode,
    pub battery_mode: BatteryMode,
    pub workload_state: String,
    pub workload_summary: String,
    pub heavy_app_count: usize,
    pub battery_full_countdown_minutes: Option<u32>,
    pub pending_battery_rule: Option<serde_json::Value>,
    pub is_admin: bool,
    pub active_overrides: ActiveOverrides,
    pub ghelper: GHelperSyncStatus,
    pub display: DisplayRefreshStatus,
    pub ai_studio_camera: AiStudioCameraStatus,
    pub awake_enabled: bool,
    pub samsung_magician: SamsungMagicianStatus,
    pub automation_enabled: bool,
    pub last_action: String,
    pub last_error: String,
    pub top_memory_processes: Vec<ProcessMemItem>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserMemoryNote {
    pub id: String,
    pub note: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedHardwareState {
    fan_mode: Option<FanMode>,
    battery_mode: Option<BatteryMode>,
    updated_at: Option<String>,
}

pub fn user_data_dir() -> PathBuf {
    let appdata = std::env::var("APPDATA").unwrap_or_else(|_| ".".to_string());
    let dir = PathBuf::from(appdata).join("omni-assistant");
    let _ = fs::create_dir_all(&dir);
    dir
}

pub struct OmniEngine {
    pub settings: AutomationSettings,
    pub sampler: HardwareSampler,
    pub ghelper_tracker: GHelperSyncTracker,
    pub fan_mode: FanMode,
    pub battery_mode: BatteryMode,
    pub fan_override_until: Option<Instant>,
    pub fan_override_source: String,
    pub battery_override_until: Option<Instant>,
    pub battery_override_source: String,
    pub refresh_override_hz: Option<u32>,
    pub refresh_override_until: Option<Instant>,
    pub last_auto_refresh_on_battery: Option<bool>,
    pub last_fan_change_at: Option<Instant>,
    pub last_mem_cleanup_at: Option<Instant>,
    pub heavy_streak: u32,
    pub calm_streak: u32,
    pub last_action: String,
    pub last_error: String,
    pub awake_enabled: bool,
}

impl OmniEngine {
    pub fn new() -> Self {
        let settings = load_automation_settings();
        let hw = load_hardware_state();
        let fan_mode = asus_acpi::read_acpi_fan_mode()
            .or(hw.fan_mode)
            .unwrap_or(FanMode::Standard);
        let battery_mode = asus_acpi::read_acpi_battery_mode()
            .or(hw.battery_mode)
            .unwrap_or(BatteryMode::Balanced);
        let awake_enabled = settings.awake_enabled;
        if awake_enabled {
            hardware::set_awake_mode(true);
        }

        let mut engine = Self {
            settings,
            sampler: HardwareSampler::new(),
            ghelper_tracker: GHelperSyncTracker::default(),
            fan_mode,
            battery_mode,
            fan_override_until: None,
            fan_override_source: "panel".to_string(),
            battery_override_until: None,
            battery_override_source: "panel".to_string(),
            refresh_override_hz: None,
            refresh_override_until: None,
            last_auto_refresh_on_battery: None,
            last_fan_change_at: None,
            last_mem_cleanup_at: None,
            heavy_streak: 0,
            calm_streak: 0,
            last_action: "Omni Assistant Rust Core aktif (ATKACPI + G-Helper Sync + Auto 60/120 Hz)."
                .to_string(),
            last_error: String::new(),
            awake_enabled,
        };
        engine.evaluate_auto_refresh(true);
        engine
    }

    pub fn save_settings(&mut self, next: AutomationSettings) -> AutomationSettings {
        self.settings = next;
        self.awake_enabled = self.settings.awake_enabled;
        hardware::set_awake_mode(self.awake_enabled);
        let path = user_data_dir().join("system-automation.json");
        if let Ok(json) = serde_json::to_string_pretty(&self.settings) {
            let _ = fs::write(path, json);
        }
        self.last_auto_refresh_on_battery = None;
        self.evaluate_auto_refresh(true);
        self.settings.clone()
    }

    pub fn set_awake(&mut self, enabled: bool) -> bool {
        self.awake_enabled = enabled;
        self.settings.awake_enabled = enabled;
        hardware::set_awake_mode(enabled);
        self.last_action = if enabled {
            "☕ Mode Awake aktif — layar & laptop dijaga tetap menyala (0 KB overhead).".to_string()
        } else {
            "🌙 Mode Awake dimatikan — sleep normal Windows berlaku.".to_string()
        };
        let path = user_data_dir().join("system-automation.json");
        if let Ok(json) = serde_json::to_string_pretty(&self.settings) {
            let _ = fs::write(path, json);
        }
        enabled
    }

    pub fn set_fan_mode(
        &mut self,
        mode: FanMode,
        is_manual: bool,
        duration_mins: u32,
        source: &str,
    ) -> Result<(), String> {
        asus_acpi::set_acpi_fan_mode(mode)?;
        self.fan_mode = mode;
        self.last_fan_change_at = Some(Instant::now());
        self.persist_hardware_state();
        if self.settings.ghelper_sync_enabled && source != "ghelper" {
            self.ghelper_tracker.sync_to_ghelper(Some(mode), None, None);
        }
        asus_acpi::sync_myasus_ini(Some(mode), None);

        if is_manual {
            let mins = duration_mins.clamp(5, 720);
            self.fan_override_until = Some(Instant::now() + Duration::from_secs(mins as u64 * 60));
            self.fan_override_source = source.to_string();
            self.last_action = format!(
                "🌀 Fan diubah ke {} ({mins} mnt, lalu balik otomatis).",
                if mode == FanMode::Performance {
                    "Performance"
                } else {
                    "Standard"
                }
            );
        } else {
            self.last_action = format!(
                "🌀 Fan otomatis disesuaikan ke {}.",
                if mode == FanMode::Performance {
                    "Performance"
                } else {
                    "Standard"
                }
            );
        }
        self.last_error.clear();
        Ok(())
    }

    pub fn set_battery_mode(
        &mut self,
        mode: BatteryMode,
        is_manual: bool,
        duration_mins: u32,
        source: &str,
    ) -> Result<(), String> {
        asus_acpi::set_acpi_battery_mode(mode)?;
        self.battery_mode = mode;
        self.persist_hardware_state();
        if self.settings.ghelper_sync_enabled && source != "ghelper" {
            self.ghelper_tracker.sync_to_ghelper(None, Some(mode), None);
        }
        asus_acpi::sync_myasus_ini(None, Some(mode));

        let label = match mode {
            BatteryMode::Lifespan => "Maximum Lifespan (60%)",
            BatteryMode::Balanced => "Balanced (80%)",
            BatteryMode::Full => "Full Capacity (100%)",
        };
        if is_manual {
            let mins = duration_mins.clamp(5, 720);
            self.battery_override_until =
                Some(Instant::now() + Duration::from_secs(mins as u64 * 60));
            self.battery_override_source = source.to_string();
            self.last_action = format!("🔋 Baterai diubah ke {label} ({mins} mnt, lalu balik otomatis).");
        } else {
            self.last_action = format!("🔋 Battery Health Charging otomatis diubah ke {label}.");
        }
        self.last_error.clear();
        Ok(())
    }

    pub fn set_display_refresh(
        &mut self,
        hz: u32,
        is_manual: bool,
        duration_mins: u32,
    ) -> Result<hardware::DisplayRefreshChangeResult, String> {
        let res = hardware::set_display_refresh_rate(hz)?;
        if self.settings.ghelper_sync_enabled {
            self.ghelper_tracker
                .sync_to_ghelper(None, None, Some(res.current_hz));
        }
        if is_manual {
            let mins = duration_mins.clamp(5, 720);
            self.refresh_override_hz = Some(res.current_hz);
            self.refresh_override_until =
                Some(Instant::now() + Duration::from_secs(mins as u64 * 60));
            self.last_action = format!("🖥️ {} (manual {mins} mnt).", res.message);
        } else {
            self.last_action = format!("🖥️ {}", res.message);
        }
        self.last_error.clear();
        Ok(res)
    }

    pub fn restore_auto(&mut self, target: &str) -> String {
        if target == "all" || target == "fan" {
            self.fan_override_until = None;
        }
        if target == "all" || target == "battery" {
            self.battery_override_until = None;
        }
        if target == "all" {
            self.refresh_override_hz = None;
            self.refresh_override_until = None;
            self.last_auto_refresh_on_battery = None;
            self.evaluate_auto_refresh(true);
        }
        self.last_action = "🔄 Kontrol dikembalikan ke mode otomatis penuh Omni Rust.".to_string();
        self.last_error.clear();
        self.last_action.clone()
    }

    pub fn sync_now_with_ghelper(&mut self) -> (String, FanMode, BatteryMode) {
        if let Some(fm) = asus_acpi::read_acpi_fan_mode() {
            self.fan_mode = fm;
        }
        if let Some(bm) = asus_acpi::read_acpi_battery_mode() {
            self.battery_mode = bm;
        }
        self.persist_hardware_state();
        let disp = hardware::read_display_refresh_info();
        if self.settings.ghelper_sync_enabled {
            self.ghelper_tracker.sync_to_ghelper(
                Some(self.fan_mode),
                Some(self.battery_mode),
                (disp.current_hz > 0).then_some(disp.current_hz),
            );
        }
        asus_acpi::sync_myasus_ini(Some(self.fan_mode), Some(self.battery_mode));

        let bat_pct = match self.battery_mode {
            BatteryMode::Lifespan => "60%",
            BatteryMode::Balanced => "80%",
            BatteryMode::Full => "100%",
        };
        let msg = format!(
            "🔗 Sinkron 3 arah selesai (Omni Rust ↔ G-Helper ↔ MyASUS): Fan {}, Baterai {}, Layar {} Hz.",
            if self.fan_mode == FanMode::Performance { "Performance" } else { "Standard" },
            bat_pct,
            disp.current_hz
        );
        self.last_action = msg.clone();
        self.last_error.clear();
        (msg, self.fan_mode, self.battery_mode)
    }

    pub fn free_memory(&mut self) -> MemoryCleanupResult {
        let res = hardware::free_up_memory_safe();
        self.last_mem_cleanup_at = Some(Instant::now());
        self.last_action = res.message.clone();
        self.last_error.clear();
        res
    }

    pub fn tick_automation(&mut self) {
        let now = Instant::now();

        if self.fan_override_until.is_some_and(|t| now >= t) {
            self.fan_override_until = None;
        }
        if self.battery_override_until.is_some_and(|t| now >= t) {
            self.battery_override_until = None;
        }
        if self.refresh_override_until.is_some_and(|t| now >= t) {
            self.refresh_override_until = None;
            self.refresh_override_hz = None;
            self.last_auto_refresh_on_battery = None;
        }

        // 1. Check external G-Helper changes (2-way sync!)
        if self.settings.ghelper_sync_enabled {
            if let Some(ext) = self.ghelper_tracker.poll_external_change() {
                let mut parts = Vec::new();
                if let Some(fm) = ext.fan_mode {
                    if fm != self.fan_mode {
                        self.fan_mode = fm;
                        self.fan_override_until = Some(now + Duration::from_secs(60 * 60));
                        self.fan_override_source = "ghelper".to_string();
                        asus_acpi::sync_myasus_ini(Some(fm), None);
                        parts.push(format!(
                            "Fan → {}",
                            if fm == FanMode::Performance { "Performance" } else { "Standard" }
                        ));
                    }
                }
                if let Some(bm) = ext.battery_mode {
                    if bm != self.battery_mode {
                        self.battery_mode = bm;
                        self.battery_override_until = Some(now + Duration::from_secs(90 * 60));
                        self.battery_override_source = "ghelper".to_string();
                        asus_acpi::sync_myasus_ini(None, Some(bm));
                        parts.push(format!("Baterai → {:?}", bm));
                    }
                }
                if !parts.is_empty() {
                    self.persist_hardware_state();
                    self.last_action = format!(
                        "🔗 Sinkron dari G-Helper: {} (MyASUS & Omni ikut sinkron).",
                        parts.join(" · ")
                    );
                }
            }
        }

        // 2. Auto Refresh Rate 60 <-> 120 Hz on AC / Battery transitions
        self.evaluate_auto_refresh(false);

        // 3. Auto Battery Protection at 100%
        let power = hardware::read_power_status();
        if self.settings.auto_battery_protection_enabled
            && !power.on_battery
            && self.battery_mode == BatteryMode::Full
            && power.is_fully_charged
            && self.battery_override_until.is_none()
        {
            if let Err(e) = self.set_battery_mode(BatteryMode::Balanced, false, 0, "auto") {
                self.last_error = e;
            }
        }

        // 4. Adaptive Fan + Safe RAM cleanup
        let (cpu_load, mem_pct, _, top_procs, _, _) = self.sampler.sample_metrics();
        let temp_c = asus_acpi::read_acpi_cpu_temp_c();
        let (workload_state, _, _) =
            classify_workload(cpu_load, mem_pct, temp_c, &top_procs, self.settings.heavy_load_app_threshold as usize);

        if workload_state == "gaming" || workload_state == "heavy" {
            self.heavy_streak += 1;
            self.calm_streak = 0;
        } else {
            self.calm_streak += 1;
            self.heavy_streak = 0;
        }

        let fan_cooldown_ok = self
            .last_fan_change_at
            .map(|t| t.elapsed() > Duration::from_secs(120))
            .unwrap_or(true);
        let temp_hot = temp_c.is_some_and(|t| t >= self.settings.hot_temperature as f32);
        let critical_temp = temp_c.is_some_and(|t| t >= 93.0);

        if self.settings.enabled && fan_cooldown_ok {
            if (self.fan_override_until.is_none() || critical_temp)
                && (temp_hot || (self.settings.adaptive_fan_by_workload && self.heavy_streak >= 2))
                && self.fan_mode != FanMode::Performance
            {
                if critical_temp {
                    self.fan_override_until = None;
                }
                let _ = self.set_fan_mode(FanMode::Performance, false, 0, "auto");
            } else if self.fan_override_until.is_none()
                && self.fan_mode != FanMode::Standard
                && self.calm_streak >= 2
                && cpu_load <= 45.0
                && temp_c.map(|t| t <= self.settings.normal_temperature as f32).unwrap_or(true)
            {
                let _ = self.set_fan_mode(FanMode::Standard, false, 0, "auto");
            }
        }

        let mem_cooldown_ok = self
            .last_mem_cleanup_at
            .map(|t| t.elapsed() > Duration::from_secs(600))
            .unwrap_or(true);
        if self.settings.memory_cleanup_enabled
            && workload_state != "gaming"
            && mem_pct as u32 >= self.settings.memory_warning_percent
            && mem_cooldown_ok
        {
            let _ = self.free_memory();
        }
    }

    pub fn evaluate_auto_refresh(&mut self, force: bool) {
        if !self.settings.auto_refresh_rate_enabled {
            return;
        }
        if self.refresh_override_until.is_some_and(|t| Instant::now() < t) {
            return;
        }
        let on_battery = hardware::read_power_status().on_battery;
        if !force && self.last_auto_refresh_on_battery == Some(on_battery) {
            return;
        }
        self.last_auto_refresh_on_battery = Some(on_battery);

        let info = hardware::read_display_refresh_info();
        if info.supported_hz.len() < 2 {
            return;
        }
        let min_hz = *info.supported_hz.iter().min().unwrap_or(&60);
        let max_hz = *info.supported_hz.iter().max().unwrap_or(&120);
        let target = if on_battery { min_hz } else { max_hz };
        if info.current_hz != target {
            if let Ok(res) = hardware::set_display_refresh_rate(target) {
                if res.changed {
                    if self.settings.ghelper_sync_enabled {
                        self.ghelper_tracker
                            .sync_to_ghelper(None, None, Some(res.current_hz));
                    }
                    self.last_action = if on_battery {
                        format!("🖥️ Mode Baterai — refresh rate otomatis turun ke {} Hz.", res.current_hz)
                    } else {
                        format!("⚡ Adaptor AC — refresh rate otomatis naik ke {} Hz.", res.current_hz)
                    };
                }
            }
        }
    }

    pub fn get_status(&mut self) -> SystemStatus {
        let (cpu_load, mem_pct, mem_avail_mb, top_procs, ghelper_running, ai_cam_running) =
            self.sampler.sample_metrics();
        let power = hardware::read_power_status();
        let disp = hardware::read_display_refresh_info();

        let temp_c = asus_acpi::read_acpi_cpu_temp_c();
        let (fan_rpm, fan_source) = match asus_acpi::read_acpi_fan_rpm() {
            Some((rpm, src)) => (Some(rpm), src),
            None => (None, "ASUS ATKACPI Native".to_string()),
        };

        let (workload_state, workload_summary, heavy_app_count) = classify_workload(
            cpu_load,
            mem_pct,
            temp_c,
            &top_procs,
            self.settings.heavy_load_app_threshold as usize,
        );

        let now = Instant::now();
        let active_overrides = ActiveOverrides {
            fan: self.fan_override_until.and_then(|until| {
                if until > now {
                    Some(OverrideBadge {
                        mode: if self.fan_mode == FanMode::Performance {
                            "performance".to_string()
                        } else {
                            "standard".to_string()
                        },
                        remaining_minutes: ((until - now).as_secs().div_ceil(60)).max(1) as u32,
                        source: self.fan_override_source.clone(),
                    })
                } else {
                    None
                }
            }),
            battery: self.battery_override_until.and_then(|until| {
                if until > now {
                    Some(OverrideBadge {
                        mode: match self.battery_mode {
                            BatteryMode::Full => "full",
                            BatteryMode::Balanced => "balanced",
                            BatteryMode::Lifespan => "lifespan",
                        }
                        .to_string(),
                        remaining_minutes: ((until - now).as_secs().div_ceil(60)).max(1) as u32,
                        source: self.battery_override_source.clone(),
                    })
                } else {
                    None
                }
            }),
        };

        let ai_cam_exe = asus_acpi::find_ai_studio_camera_exe();
        SystemStatus {
            temperature_celsius: temp_c,
            temperature_source: if temp_c.is_some() {
                "ASUS ATKACPI EC".to_string()
            } else {
                "Sensor EC tidak diekspos".to_string()
            },
            hardware_monitor_connected: asus_acpi::acpi_is_available(),
            cpu_load_percent: Some(cpu_load.round()),
            gpu_name: Some("Intel(R) Iris(R) Xe Graphics".to_string()),
            gpu_temperature_celsius: None,
            gpu_load_percent: None,
            gpu_shared_memory_used_mb: None,
            gpu_shared_memory_total_mb: None,
            fan_rpm,
            fan_source,
            memory_used_percent: mem_pct,
            memory_available_mb: mem_avail_mb,
            on_battery: power.on_battery,
            battery_percent: power.battery_percent,
            fan_mode: self.fan_mode,
            battery_mode: self.battery_mode,
            workload_state,
            workload_summary,
            heavy_app_count,
            battery_full_countdown_minutes: None,
            pending_battery_rule: None,
            is_admin: hardware::is_process_elevated(),
            active_overrides,
            ghelper: self
                .ghelper_tracker
                .build_status(self.settings.ghelper_sync_enabled, ghelper_running),
            display: DisplayRefreshStatus {
                width: disp.width,
                height: disp.height,
                current_hz: disp.current_hz,
                supported_hz: disp.supported_hz,
                auto_refresh_rate_enabled: self.settings.auto_refresh_rate_enabled,
                manual_override_hz: self
                    .refresh_override_until
                    .and_then(|u| (u > now).then_some(self.refresh_override_hz).flatten()),
            },
            ai_studio_camera: AiStudioCameraStatus {
                installed: ai_cam_exe.is_some(),
                running: ai_cam_running,
                exe_path: ai_cam_exe.map(|p| p.to_string_lossy().to_string()),
            },
            awake_enabled: self.awake_enabled,
            samsung_magician: SamsungMagicianStatus {
                installed: false,
                service_running: false,
                drive_name: None,
                temperature_celsius: None,
                warning_temperature_celsius: None,
                activity_percent: None,
                read_bytes_per_second: None,
                write_bytes_per_second: None,
                current_mode: "unknown".to_string(),
                recommended_mode: "unknown".to_string(),
                recommendation_reason: "Samsung Magician background dinonaktifkan untuk hemat RAM.".to_string(),
                automatic_enabled: false,
                restart_may_be_required: false,
                performance_advisory: None,
            },
            automation_enabled: self.settings.enabled,
            last_action: self.last_action.clone(),
            last_error: self.last_error.clone(),
            top_memory_processes: top_procs.into_iter().take(6).collect(),
            updated_at: chrono::Utc::now().to_rfc3339(),
        }
    }

    fn persist_hardware_state(&self) {
        let state = PersistedHardwareState {
            fan_mode: Some(self.fan_mode),
            battery_mode: Some(self.battery_mode),
            updated_at: Some(chrono::Utc::now().to_rfc3339()),
        };
        let path = user_data_dir().join("hardware-state.json");
        if let Ok(json) = serde_json::to_string_pretty(&state) {
            let _ = fs::write(path, json);
        }
    }
}

fn load_automation_settings() -> AutomationSettings {
    let path = user_data_dir().join("system-automation.json");
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn load_hardware_state() -> PersistedHardwareState {
    let path = user_data_dir().join("hardware-state.json");
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn classify_workload(
    cpu_load: f32,
    mem_pct: u8,
    temp_c: Option<f32>,
    top_procs: &[ProcessMemItem],
    threshold: usize,
) -> (String, String, usize) {
    const IGNORED: &[&str] = &[
        "svchost",
        "system",
        "idle",
        "memory compression",
        "dwm",
        "csrss",
        "explorer",
        "msmpeng",
        "omni-assistant-rust",
    ];
    const GAMES: &[&str] = &[
        "valorant",
        "genshinimpact",
        "starrail",
        "roblox",
        "minecraft",
        "gta5",
        "cs2",
        "dota2",
        "pubg",
        "fortnite",
        "cyberpunk",
        "eldenring",
    ];

    let mut heavy = HashSet::new();
    let mut game: Option<String> = None;
    for p in top_procs {
        let norm = p.name.to_ascii_lowercase();
        if IGNORED.contains(&norm.as_str()) {
            continue;
        }
        if p.memory_mb >= 250 {
            heavy.insert(norm.clone());
        }
        if game.is_none() && GAMES.iter().any(|kw| norm.contains(kw)) {
            game = Some(p.name.clone());
        }
    }

    if let Some(g) = game {
        if cpu_load >= 25.0 {
            return (
                "gaming".to_string(),
                format!("Gaming terdeteksi ({g}, CPU {:.0}%)", cpu_load),
                heavy.len(),
            );
        }
    }

    let mut reasons = Vec::new();
    if heavy.len() >= threshold.max(2) && (mem_pct >= 68 || cpu_load >= 35.0) {
        reasons.push(format!("{} app berat", heavy.len()));
    }
    if cpu_load >= 65.0 {
        reasons.push(format!("CPU {:.0}%", cpu_load));
    }
    if mem_pct >= 82 {
        reasons.push(format!("RAM {mem_pct}%"));
    }
    if let Some(t) = temp_c {
        if t >= 76.0 {
            reasons.push(format!("Suhu {:.0}°C", t));
        }
    }

    if !reasons.is_empty() {
        return (
            "heavy".to_string(),
            format!("Kerja berat ({})", reasons.join(", ")),
            heavy.len(),
        );
    }
    if cpu_load >= 20.0 || heavy.len() >= 2 || mem_pct >= 60 {
        return (
            "normal".to_string(),
            format!("Normal ({} app aktif, RAM {mem_pct}%)", heavy.len()),
            heavy.len(),
        );
    }
    ("idle".to_string(), format!("Santai (RAM {mem_pct}%)"), heavy.len())
}
