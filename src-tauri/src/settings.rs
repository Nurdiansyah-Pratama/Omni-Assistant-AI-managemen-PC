//! Shared state, settings persistence (100% compatible with Electron %APPDATA%\omni-assistant),
//! workload classifier, and autonomous control loop in pure Rust.

use std::fs;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::asus_acpi::{
    self, AiStudioCameraStatus, BatteryMode, FanMode, GHelperSyncStatus, GHelperSyncTracker,
};
use crate::asus_controls::{self, MyAsusPatch, MyAsusState};
use crate::hardware::{
    self, DisplayRefreshStatus, HardwareSampler, MemoryCleanupResult, ProcessMemItem,
};
use crate::hardware_intel::{
    self, HardwareIntelEngine, HardwareIntelligenceSnapshot,
};
use crate::ipc_bridge::{self, UnifiedSyncPatch};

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
    pub control_mode: String,         // derived legacy summary: "manual" when both fan & battery manual, else "auto"
    pub fan_control_mode: String,     // "auto" | "manual"
    pub battery_control_mode: String, // "auto" | "manual"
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
            control_mode: "auto".to_string(),
            fan_control_mode: "auto".to_string(),
            battery_control_mode: "auto".to_string(),
        }
    }
}

fn normalize_control_mode(raw: &str) -> &'static str {
    if raw.trim().eq_ignore_ascii_case("manual") {
        "manual"
    } else {
        "auto"
    }
}

impl AutomationSettings {
    pub fn normalize_modes(&mut self) {
        self.fan_control_mode = normalize_control_mode(&self.fan_control_mode).to_string();
        self.battery_control_mode = normalize_control_mode(&self.battery_control_mode).to_string();
        self.control_mode = if self.fan_control_mode == "manual" && self.battery_control_mode == "manual" {
            "manual".to_string()
        } else {
            "auto".to_string()
        };
    }

    pub fn fan_is_manual(&self) -> bool {
        self.fan_control_mode == "manual"
    }

    pub fn battery_is_manual(&self) -> bool {
        self.battery_control_mode == "manual"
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
    pub battery_limit: u32,
    pub workload_state: String,
    pub workload_summary: String,
    pub heavy_app_count: usize,
    pub battery_full_countdown_minutes: Option<u32>,
    pub pending_battery_rule: Option<serde_json::Value>,
    pub is_admin: bool,
    pub control_mode: String,
    pub fan_control_mode: String,
    pub battery_control_mode: String,
    pub ghelper_live_connected: bool,
    pub myasus: MyAsusState,
    pub active_overrides: ActiveOverrides,
    pub ghelper: GHelperSyncStatus,
    pub display: DisplayRefreshStatus,
    pub ai_studio_camera: AiStudioCameraStatus,
    pub pc_manager: crate::startup_and_tasks::PcManagerStatus,
    pub last_boost: Option<hardware::PcBoostResult>,
    pub awake_enabled: bool,
    pub samsung_magician: SamsungMagicianStatus,
    pub automation_enabled: bool,
    pub last_action: String,
    pub last_error: String,
    pub top_memory_processes: Vec<ProcessMemItem>,
    pub hardware_intel: HardwareIntelligenceSnapshot,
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
    pub battery_limit: u32,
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
    pub quiet_streak: u32,
    pub last_action: String,
    pub last_error: String,
    pub awake_enabled: bool,
    pub myasus: MyAsusState,
    pub last_boost: Option<hardware::PcBoostResult>,
    pub ghelper_live_connected: bool,
    pub last_ghelper_ping_at: Option<Instant>,
    pub hw_intel: HardwareIntelEngine,
}

impl OmniEngine {
    pub fn new() -> Self {
        let mut settings = load_automation_settings();
        settings.normalize_modes();
        let hw = load_hardware_state();
        let fan_mode = asus_acpi::read_acpi_fan_mode()
            .or(hw.fan_mode)
            .unwrap_or(FanMode::Standard);
        let battery_mode = asus_acpi::read_acpi_battery_mode()
            .or(hw.battery_mode)
            .unwrap_or(BatteryMode::Balanced);
        let battery_limit = asus_acpi::read_acpi_battery_limit().unwrap_or(match battery_mode {
            BatteryMode::Lifespan => 60,
            BatteryMode::Balanced => 80,
            BatteryMode::Full => 100,
        });
        let awake_enabled = settings.awake_enabled;
        if awake_enabled {
            hardware::set_awake_mode(true);
        }
        let saved_myasus = load_myasus_state();
        let myasus = asus_controls::snapshot_myasus_state(&saved_myasus);

        let sampler = HardwareSampler::new();
        let total_ram_mb = sampler.total_ram_mb();
        let hw_intel = HardwareIntelEngine::new(total_ram_mb, fan_mode);

        let mut engine = Self {
            settings,
            sampler,
            ghelper_tracker: GHelperSyncTracker::default(),
            fan_mode,
            battery_mode,
            battery_limit,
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
            quiet_streak: 0,
            last_action: "Omni Assistant Rust Core aktif (ATKACPI + Live Sync G-Helper + MyASUS Native)."
                .to_string(),
            last_error: String::new(),
            awake_enabled,
            myasus,
            last_boost: None,
            ghelper_live_connected: false,
            last_ghelper_ping_at: None,
            hw_intel,
        };
        engine.evaluate_auto_refresh(true);
        engine
    }

    pub fn push_live_to_ghelper(&mut self) {
        if !self.settings.ghelper_sync_enabled {
            return;
        }
        let unified = ipc_bridge::build_unified_state(self, "omni");
        ipc_bridge::push_state_to_ghelper_async(unified);
        self.ghelper_tracker.last_sync_at = Some(chrono::Utc::now().to_rfc3339());
        self.ghelper_tracker.last_sync_direction = Some("omni->ghelper".to_string());
    }

    pub fn set_control_mode(&mut self, mode: &str, source: &str) -> String {
        self.set_control_mode_target("all", mode, source)
    }

    pub fn set_control_mode_target(&mut self, target: &str, mode: &str, source: &str) -> String {
        let norm = normalize_control_mode(mode);
        let scope = match target.trim().to_ascii_lowercase().as_str() {
            "fan" | "kipas" => "fan",
            "battery" | "baterai" | "batre" => "battery",
            _ => "all",
        };

        if scope == "fan" || scope == "all" {
            self.settings.fan_control_mode = norm.to_string();
            if norm == "auto" {
                self.fan_override_until = None;
            }
        }
        if scope == "battery" || scope == "all" {
            self.settings.battery_control_mode = norm.to_string();
            if norm == "auto" {
                self.battery_override_until = None;
            }
        }
        if scope == "all" && norm == "auto" {
            self.refresh_override_hz = None;
            self.refresh_override_until = None;
            self.last_auto_refresh_on_battery = None;
            self.evaluate_auto_refresh(true);
        }

        self.settings.normalize_modes();
        self.persist_automation_settings();

        self.last_action = match (scope, norm) {
            ("fan", "manual") => "🎛️ Mode Kipas diubah ke MANUAL — kecepatan kipas dikunci sesuai pilihanmu (Mode Baterai tidak ikut berubah).".to_string(),
            ("fan", _) => "🤖 Mode Kipas diubah ke OTOMATIS — Omni adaptif mengatur kipas sesuai suhu & beban kerja.".to_string(),
            ("battery", "manual") => "🎛️ Mode Baterai diubah ke MANUAL — batas cas baterai dikunci sesuai pilihanmu (Mode Kipas tidak ikut berubah).".to_string(),
            ("battery", _) => "🤖 Mode Baterai diubah ke OTOMATIS — Omni menjaga kesehatan baterai secara adaptif.".to_string(),
            (_, "manual") => "🎛️ Mode Kipas & Baterai diubah ke MANUAL — bebas atur dari Omni maupun G-Helper tanpa tertimpa Auto.".to_string(),
            _ => "🤖 Mode Kipas & Baterai diubah ke OTOMATIS — Omni adaptif mengatur kipas, baterai & refresh rate secara sinkron dengan G-Helper.".to_string(),
        };
        self.last_error.clear();
        if source != "ghelper" {
            self.push_live_to_ghelper();
        }
        self.last_action.clone()
    }

    pub fn update_myasus_controls(&mut self, patch: MyAsusPatch, source: &str) -> String {
        let actions = asus_controls::apply_myasus_patch(&mut self.myasus, &patch, source == "ghelper");
        self.persist_myasus_state();
        if !actions.is_empty() {
            self.last_action = format!("⚙️ Kontrol ASUS: {}", actions.join(" · "));
        } else {
            self.last_action = "⚙️ Pengaturan ASUS sudah sesuai.".to_string();
        }
        self.last_error.clear();
        if source != "ghelper" {
            self.push_live_to_ghelper();
        }
        self.last_action.clone()
    }

    pub fn apply_external_ghelper_sync(&mut self, patch: &UnifiedSyncPatch) {
        let now = Instant::now();
        let mut notes = Vec::new();
        self.ghelper_live_connected = true;
        self.last_ghelper_ping_at = Some(now);

        let mut modes_changed = false;
        if let Some(ref fcm) = patch.fan_control_mode {
            let norm = normalize_control_mode(fcm);
            if self.settings.fan_control_mode != norm {
                self.settings.fan_control_mode = norm.to_string();
                if norm == "auto" {
                    self.fan_override_until = None;
                }
                modes_changed = true;
                notes.push(format!("Mode Kipas → {}", if norm == "manual" { "Manual" } else { "Otomatis" }));
            }
        }
        if let Some(ref bcm) = patch.battery_control_mode {
            let norm = normalize_control_mode(bcm);
            if self.settings.battery_control_mode != norm {
                self.settings.battery_control_mode = norm.to_string();
                if norm == "auto" {
                    self.battery_override_until = None;
                }
                modes_changed = true;
                notes.push(format!("Mode Baterai → {}", if norm == "manual" { "Manual" } else { "Otomatis" }));
            }
        }
        // Backward-compatible legacy `controlMode` patch when neither split mode was provided
        if patch.fan_control_mode.is_none() && patch.battery_control_mode.is_none() {
            if let Some(ref cm) = patch.control_mode {
                let norm = normalize_control_mode(cm);
                if self.settings.fan_control_mode != norm || self.settings.battery_control_mode != norm {
                    self.settings.fan_control_mode = norm.to_string();
                    self.settings.battery_control_mode = norm.to_string();
                    if norm == "auto" {
                        self.fan_override_until = None;
                        self.battery_override_until = None;
                        self.refresh_override_until = None;
                    }
                    modes_changed = true;
                    notes.push(format!("Mode → {}", if norm == "manual" { "Manual" } else { "Otomatis" }));
                }
            }
        }
        if modes_changed {
            self.settings.normalize_modes();
            self.persist_automation_settings();
        }

        if let Some(ref fm_str) = patch.fan_mode {
            let fm = FanMode::from_str_lenient(fm_str);
            // User changed Fan / Fans+Power from G-Helper -> automatically switch Fan Control Mode to MANUAL
            // unless the patch explicitly requested "auto". Battery Control Mode stays untouched.
            if patch.fan_control_mode.as_deref().map(normalize_control_mode) != Some("auto")
                && !self.settings.fan_is_manual()
            {
                self.settings.fan_control_mode = "manual".to_string();
                self.fan_override_until = None;
                modes_changed = true;
                notes.push("Mode Kipas → Manual".to_string());
            }
            if fm != self.fan_mode {
                self.fan_mode = fm;
                if !self.settings.fan_is_manual() {
                    self.fan_override_until = Some(now + Duration::from_secs(60 * 60));
                    self.fan_override_source = "ghelper".to_string();
                } else {
                    self.fan_override_until = None;
                }
                asus_acpi::sync_myasus_ini(Some(fm), None);
                notes.push(format!("Fan → {}", fm.label_id()));
            }
        }

        let incoming_bat = patch
            .battery_mode
            .as_deref()
            .map(|s| match s.to_ascii_lowercase().as_str() {
                "lifespan" => BatteryMode::Lifespan,
                "full" => BatteryMode::Full,
                _ => BatteryMode::Balanced,
            })
            .or_else(|| {
                patch.battery_limit.map(|lim| {
                    if lim <= 65 {
                        BatteryMode::Lifespan
                    } else if lim <= 85 {
                        BatteryMode::Balanced
                    } else {
                        BatteryMode::Full
                    }
                })
            });
        // User changed Battery Charge Limit / Full Charge from G-Helper -> automatically switch Battery Control Mode to MANUAL
        // unless the patch explicitly requested "auto". Fan Control Mode stays untouched.
        if (patch.battery_limit.is_some() || patch.battery_mode.is_some())
            && patch.battery_control_mode.as_deref().map(normalize_control_mode) != Some("auto")
            && !self.settings.battery_is_manual()
        {
            self.settings.battery_control_mode = "manual".to_string();
            self.battery_override_until = None;
            modes_changed = true;
            notes.push("Mode Baterai → Manual".to_string());
        }
        if let Some(lim) = patch.battery_limit {
            let clamped = lim.clamp(40, 100);
            if self.battery_limit != clamped {
                self.battery_limit = clamped;
                notes.push(format!("Limit Baterai → {clamped}%"));
            }
        }
        if let Some(bm) = incoming_bat {
            if bm != self.battery_mode {
                self.battery_mode = bm;
                if patch.battery_limit.is_none() {
                    self.battery_limit = match bm {
                        BatteryMode::Lifespan => 60,
                        BatteryMode::Balanced => 80,
                        BatteryMode::Full => 100,
                    };
                }
                if !self.settings.battery_is_manual() {
                    self.battery_override_until = Some(now + Duration::from_secs(90 * 60));
                    self.battery_override_source = "ghelper".to_string();
                } else {
                    self.battery_override_until = None;
                }
                asus_acpi::sync_myasus_ini(None, Some(bm));
                notes.push(format!("Baterai → {:?}", bm));
            }
        }
        if modes_changed {
            self.settings.normalize_modes();
            self.persist_automation_settings();
        }

        if let Some(auto_rr) = patch.auto_refresh_rate {
            if self.settings.auto_refresh_rate_enabled != auto_rr {
                self.settings.auto_refresh_rate_enabled = auto_rr;
                self.persist_automation_settings();
                notes.push(format!("Auto Refresh → {}", if auto_rr { "ON" } else { "OFF" }));
            }
        }

        if let Some(hz) = patch.refresh_rate_hz {
            if hz >= 30 && self.settings.control_mode == "auto" && !self.settings.auto_refresh_rate_enabled {
                self.refresh_override_hz = Some(hz);
                self.refresh_override_until = Some(now + Duration::from_secs(60 * 60));
            }
        }

        if let Some(awake) = patch.awake_enabled {
            if self.awake_enabled != awake {
                self.awake_enabled = awake;
                self.settings.awake_enabled = awake;
                hardware::set_awake_mode(awake);
                self.persist_automation_settings();
                notes.push(format!("Awake → {}", if awake { "ON" } else { "OFF" }));
            }
        }

        if let Some(ref mp) = patch.myasus {
            let acts = asus_controls::apply_myasus_patch(&mut self.myasus, mp, true);
            self.persist_myasus_state();
            notes.extend(acts);
        }

        if let Some(ref boost) = patch.last_boost {
            self.last_boost = Some(boost.clone());
            notes.push(format!(
                "PC Boost ({}%→{}%, +{} MB RAM, Temp -{:.1} MB)",
                boost.ram_before_pct, boost.ram_after_pct, boost.ram_freed_mb, boost.temp_cleaned_mb
            ));
        }

        self.persist_hardware_state();
        self.ghelper_tracker.prime_baseline();
        self.ghelper_tracker.last_sync_at = Some(chrono::Utc::now().to_rfc3339());
        self.ghelper_tracker.last_sync_direction = Some("ghelper->omni".to_string());
        if !notes.is_empty() {
            self.last_action = format!("🔗 Sinkron live dari G-Helper: {}", notes.join(" · "));
        }
    }

    fn persist_automation_settings(&self) {
        #[cfg(not(test))]
        {
            let path = user_data_dir().join("system-automation.json");
            if let Ok(json) = serde_json::to_string_pretty(&self.settings) {
                let _ = fs::write(path, json);
            }
        }
    }

    fn persist_myasus_state(&self) {
        #[cfg(not(test))]
        {
            let path = user_data_dir().join("myasus-state.json");
            if let Ok(json) = serde_json::to_string_pretty(&self.myasus) {
                let _ = fs::write(path, json);
            }
        }
    }

    pub fn save_settings(&mut self, next: AutomationSettings) -> AutomationSettings {
        self.settings = next;
        self.settings.normalize_modes();
        self.awake_enabled = self.settings.awake_enabled;
        hardware::set_awake_mode(self.awake_enabled);
        self.persist_automation_settings();
        self.last_auto_refresh_on_battery = None;
        self.evaluate_auto_refresh(true);
        self.push_live_to_ghelper();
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
        self.persist_automation_settings();
        self.push_live_to_ghelper();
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
        // Verify fan command against actual ASUS ATKACPI readback
        let verified_readback = asus_acpi::read_acpi_fan_mode();
        self.hw_intel.record_fan_verification(mode, verified_readback);
        self.persist_hardware_state();
        if self.settings.ghelper_sync_enabled && source != "ghelper" {
            self.ghelper_tracker.sync_to_ghelper(Some(mode), None, None);
            self.push_live_to_ghelper();
        }
        asus_acpi::sync_myasus_ini(Some(mode), None);

        if is_manual && !self.settings.fan_is_manual() {
            let mins = duration_mins.clamp(5, 720);
            self.fan_override_until = Some(Instant::now() + Duration::from_secs(mins as u64 * 60));
            self.fan_override_source = source.to_string();
            self.last_action = format!(
                "🌀 Fan diubah ke {} ({mins} mnt, lalu balik otomatis).",
                mode.label_id()
            );
        } else if is_manual {
            self.last_action = format!("🌀 Fan diubah ke {} (Mode Manual Kipas).", mode.label_id());
        } else {
            self.last_action = format!("🌀 Fan otomatis disesuaikan ke {}.", mode.label_id());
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
        self.battery_limit = match mode {
            BatteryMode::Lifespan => 60,
            BatteryMode::Balanced => 80,
            BatteryMode::Full => 100,
        };
        self.persist_hardware_state();
        if self.settings.ghelper_sync_enabled && source != "ghelper" {
            self.ghelper_tracker.sync_to_ghelper(None, Some(mode), None);
            self.push_live_to_ghelper();
        }
        asus_acpi::sync_myasus_ini(None, Some(mode));

        let label = match mode {
            BatteryMode::Lifespan => "Maximum Lifespan (60%)",
            BatteryMode::Balanced => "Balanced (80%)",
            BatteryMode::Full => "Full Capacity (100%)",
        };
        if is_manual && !self.settings.battery_is_manual() {
            let mins = duration_mins.clamp(5, 720);
            self.battery_override_until =
                Some(Instant::now() + Duration::from_secs(mins as u64 * 60));
            self.battery_override_source = source.to_string();
            self.last_action = format!("🔋 Baterai diubah ke {label} ({mins} mnt, lalu balik otomatis).");
        } else if is_manual {
            self.last_action = format!("🔋 Baterai diubah ke {label} (Mode Manual Baterai).");
        } else {
            self.last_action = format!("🔋 Battery Health Charging otomatis diubah ke {label}.");
        }
        self.last_error.clear();
        Ok(())
    }

    pub fn set_battery_limit(&mut self, limit: u32, source: &str) -> Result<String, String> {
        let clamped = asus_acpi::set_acpi_battery_limit(limit)?;
        self.battery_limit = clamped;
        self.battery_mode = if clamped <= 65 {
            BatteryMode::Lifespan
        } else if clamped <= 85 {
            BatteryMode::Balanced
        } else {
            BatteryMode::Full
        };
        self.persist_hardware_state();
        if !self.settings.battery_is_manual() {
            self.battery_override_until = Some(Instant::now() + Duration::from_secs(90 * 60));
            self.battery_override_source = source.to_string();
        }
        if self.settings.ghelper_sync_enabled && source != "ghelper" {
            self.push_live_to_ghelper();
        }
        asus_acpi::sync_myasus_ini(None, Some(self.battery_mode));
        self.last_action = format!("🔋 Batas cas baterai diubah ke {clamped}% (sinkron ke G-Helper).");
        self.last_error.clear();
        Ok(self.last_action.clone())
    }

    pub fn set_auto_refresh_rate(&mut self, enabled: bool, source: &str) -> String {
        self.settings.auto_refresh_rate_enabled = enabled;
        self.persist_automation_settings();
        if enabled {
            self.refresh_override_hz = None;
            self.refresh_override_until = None;
            self.last_auto_refresh_on_battery = None;
            self.evaluate_auto_refresh(true);
        }
        if self.settings.ghelper_sync_enabled && source != "ghelper" {
            self.push_live_to_ghelper();
        }
        self.last_action = if enabled {
            "🖥️ Auto Refresh Rate (60/120 Hz otomatis) diaktifkan — sinkron ke G-Helper.".to_string()
        } else {
            "🖥️ Auto Refresh Rate dimatikan (mode manual Hz) — sinkron ke G-Helper.".to_string()
        };
        self.last_error.clear();
        self.last_action.clone()
    }

    pub fn run_pc_boost(&mut self, source: &str) -> hardware::PcBoostResult {
        let res = hardware::run_pc_boost_native(source);
        self.last_mem_cleanup_at = Some(Instant::now());
        self.last_boost = Some(res.clone());
        self.last_action = res.message.clone();
        self.last_error.clear();
        if self.settings.ghelper_sync_enabled && source != "ghelper" {
            self.push_live_to_ghelper();
        }
        res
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
            self.push_live_to_ghelper();
        }
        if is_manual && self.settings.control_mode == "auto" {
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
            self.settings.fan_control_mode = "auto".to_string();
            self.fan_override_until = None;
        }
        if target == "all" || target == "battery" {
            self.settings.battery_control_mode = "auto".to_string();
            self.battery_override_until = None;
        }
        self.settings.normalize_modes();
        self.persist_automation_settings();
        if target == "all" {
            self.refresh_override_hz = None;
            self.refresh_override_until = None;
            self.last_auto_refresh_on_battery = None;
            self.evaluate_auto_refresh(true);
        }
        self.last_action = match target {
            "fan" => "🔄 Mode Kipas dikembalikan ke otomatis.".to_string(),
            "battery" => "🔄 Mode Baterai dikembalikan ke otomatis.".to_string(),
            _ => "🔄 Kontrol Kipas & Baterai dikembalikan ke mode otomatis penuh Omni Rust.".to_string(),
        };
        self.last_error.clear();
        self.push_live_to_ghelper();
        self.last_action.clone()
    }

    pub fn sync_now_with_ghelper(&mut self) -> (String, FanMode, BatteryMode) {
        if let Some(fm) = asus_acpi::read_acpi_fan_mode() {
            self.fan_mode = fm;
        }
        if let Some(bm) = asus_acpi::read_acpi_battery_mode() {
            self.battery_mode = bm;
        }
        self.myasus = asus_controls::snapshot_myasus_state(&self.myasus);
        self.persist_hardware_state();
        self.persist_myasus_state();
        let disp = hardware::read_display_refresh_info();
        if self.settings.ghelper_sync_enabled {
            self.ghelper_tracker.sync_to_ghelper(
                Some(self.fan_mode),
                Some(self.battery_mode),
                (disp.current_hz > 0).then_some(disp.current_hz),
            );
            self.ghelper_live_connected = ipc_bridge::ping_ghelper_live();
            self.push_live_to_ghelper();
        }
        asus_acpi::sync_myasus_ini(Some(self.fan_mode), Some(self.battery_mode));

        let bat_pct = match self.battery_mode {
            BatteryMode::Lifespan => "60%",
            BatteryMode::Balanced => "80%",
            BatteryMode::Full => "100%",
        };
        let msg = format!(
            "🔗 Sinkron 2-arah real-time selesai (Omni ↔ G-Helper): Kipas {} ({}), Baterai {} ({}), Layar {} Hz.",
            self.fan_mode.label_id(),
            if self.settings.fan_is_manual() { "Manual" } else { "Auto" },
            bat_pct,
            if self.settings.battery_is_manual() { "Manual" } else { "Auto" },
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
                let mut auto_modes_updated = false;
                if let Some(fm) = ext.fan_mode {
                    if fm != self.fan_mode {
                        self.fan_mode = fm;
                        self.settings.fan_control_mode = "manual".to_string();
                        self.fan_override_until = None;
                        auto_modes_updated = true;
                        asus_acpi::sync_myasus_ini(Some(fm), None);
                        parts.push(format!("Fan → {} (Manual)", fm.label_id()));
                    }
                }
                if let Some(bm) = ext.battery_mode {
                    if bm != self.battery_mode {
                        self.battery_mode = bm;
                        self.settings.battery_control_mode = "manual".to_string();
                        self.battery_override_until = None;
                        auto_modes_updated = true;
                        asus_acpi::sync_myasus_ini(None, Some(bm));
                        parts.push(format!("Baterai → {:?} (Manual)", bm));
                    }
                }
                if auto_modes_updated {
                    self.settings.normalize_modes();
                    self.persist_automation_settings();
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

        // 3. Auto Battery Protection at 100% (runs independently whenever Battery Control Mode == AUTO)
        if !self.settings.battery_is_manual() {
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
        }

        // 4. Adaptive Fan (runs independently whenever Fan Control Mode == AUTO) + Safe RAM cleanup
        let (cpu_load, mem_pct, _, top_procs, _, _) = self.sampler.sample_metrics();
        let temp_c = asus_acpi::read_acpi_cpu_temp_c();
        let clock_mhz = self.sampler.avg_cpu_clock_mhz();
        self.hw_intel
            .record_sample(chrono::Utc::now().timestamp(), temp_c, cpu_load, clock_mhz);
        let (workload_state, _, _) = hardware_intel::classify_workload_profile(
            cpu_load,
            mem_pct,
            temp_c,
            &top_procs,
            self.settings.heavy_load_app_threshold as usize,
        );

        let quiet_enter_temp = ((self.settings.normal_temperature as f32) - 14.0).clamp(48.0, 58.0);
        if workload_state == "gaming" || workload_state == "heavy" {
            self.heavy_streak += 1;
            self.calm_streak = 0;
            self.quiet_streak = 0;
        } else {
            self.calm_streak += 1;
            self.heavy_streak = 0;
            if cpu_load <= 22.0 && temp_c.is_some_and(|t| t <= quiet_enter_temp) {
                self.quiet_streak = self.quiet_streak.saturating_add(1);
            } else {
                self.quiet_streak = 0;
            }
        }

        let secs_since_change = self
            .last_fan_change_at
            .map(|t| t.elapsed().as_secs())
            .unwrap_or(u64::MAX);
        let critical_temp = temp_c.is_some_and(|t| t >= 93.0);

        if self.settings.enabled && !self.settings.fan_is_manual() {
            if let Some(target_fan) = decide_adaptive_fan_mode(&AdaptiveFanInput {
                current_mode: self.fan_mode,
                temp_c,
                cpu_load,
                workload_state: &workload_state,
                adaptive_by_workload: self.settings.adaptive_fan_by_workload,
                hot_temp: self.settings.hot_temperature as f32,
                normal_temp: self.settings.normal_temperature as f32,
                heavy_streak: self.heavy_streak,
                calm_streak: self.calm_streak,
                quiet_streak: self.quiet_streak,
                override_active: self.fan_override_until.is_some(),
                secs_since_change,
            }) {
                if critical_temp {
                    self.fan_override_until = None;
                }
                let _ = self.set_fan_mode(target_fan, false, 0, "auto");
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
        if self.settings.control_mode == "manual" || !self.settings.auto_refresh_rate_enabled {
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
        let clock_mhz = self.sampler.avg_cpu_clock_mhz();
        self.hw_intel
            .record_sample(chrono::Utc::now().timestamp(), temp_c, cpu_load, clock_mhz);
        let (fan_rpm, fan_source) = match asus_acpi::read_acpi_fan_rpm() {
            Some((rpm, src)) => (Some(rpm), src),
            None => (None, "ASUS ATKACPI Native".to_string()),
        };

        let (workload_state, workload_summary, heavy_app_count) =
            hardware_intel::classify_workload_profile(
                cpu_load,
                mem_pct,
                temp_c,
                &top_procs,
                self.settings.heavy_load_app_threshold as usize,
            );

        let now = Instant::now();
        let target_running = self.sampler.has_process_named("asustargetmode");
        self.myasus =
            asus_controls::snapshot_myasus_state_with_target(&self.myasus, Some(target_running));
        if ghelper_running
            && self
                .last_ghelper_ping_at
                .is_none_or(|t| t.elapsed() > Duration::from_secs(20))
        {
            self.ghelper_live_connected = ipc_bridge::ping_ghelper_live();
            self.last_ghelper_ping_at = Some(now);
        } else if !ghelper_running {
            self.ghelper_live_connected = false;
        }

        let active_overrides = ActiveOverrides {
            fan: self.fan_override_until.and_then(|until| {
                if until > now {
                    Some(OverrideBadge {
                        mode: match self.fan_mode {
                            FanMode::Performance => "performance",
                            FanMode::Whisper => "whisper",
                            FanMode::Standard => "standard",
                        }
                        .to_string(),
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
        let acpi_ok = asus_acpi::acpi_is_available();
        let gpu_info = self.hw_intel.gpu_info().clone();
        let intel_snap = self.hw_intel.build_snapshot(
            acpi_ok,
            temp_c,
            fan_rpm,
            power.battery_percent,
            mem_pct,
        );
        SystemStatus {
            temperature_celsius: temp_c,
            temperature_source: if temp_c.is_some() {
                "ASUS ATKACPI EC".to_string()
            } else {
                "Sensor EC tidak diekspos".to_string()
            },
            hardware_monitor_connected: acpi_ok,
            cpu_load_percent: Some(cpu_load.round()),
            gpu_name: gpu_info.name,
            gpu_temperature_celsius: gpu_info.temperature_celsius,
            gpu_load_percent: gpu_info.utilization_percent,
            gpu_shared_memory_used_mb: None,
            gpu_shared_memory_total_mb: gpu_info.shared_memory_total_mb,
            fan_rpm,
            fan_source,
            memory_used_percent: mem_pct,
            memory_available_mb: mem_avail_mb,
            on_battery: power.on_battery,
            battery_percent: power.battery_percent,
            fan_mode: self.fan_mode,
            battery_mode: self.battery_mode,
            battery_limit: self.battery_limit,
            workload_state,
            workload_summary,
            heavy_app_count,
            battery_full_countdown_minutes: None,
            pending_battery_rule: None,
            is_admin: hardware::is_process_elevated(),
            control_mode: self.settings.control_mode.clone(),
            fan_control_mode: self.settings.fan_control_mode.clone(),
            battery_control_mode: self.settings.battery_control_mode.clone(),
            ghelper_live_connected: self.ghelper_live_connected,
            myasus: self.myasus.clone(),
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
            pc_manager: hardware::detect_pc_manager_status(),
            last_boost: self.last_boost.clone(),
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
            hardware_intel: intel_snap,
            updated_at: chrono::Utc::now().to_rfc3339(),
        }
    }

    fn persist_hardware_state(&self) {
        #[cfg(not(test))]
        {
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
}

pub struct AdaptiveFanInput<'a> {
    pub current_mode: FanMode,
    pub temp_c: Option<f32>,
    pub cpu_load: f32,
    pub workload_state: &'a str,
    pub adaptive_by_workload: bool,
    pub hot_temp: f32,
    pub normal_temp: f32,
    pub heavy_streak: u32,
    pub calm_streak: u32,
    pub quiet_streak: u32,
    pub override_active: bool,
    pub secs_since_change: u64,
}

/// 3-tier adaptive fan controller (`Whisper` <-> `Standard` <-> `Performance`) with thermal &
/// CPU-load deadbands so the fan never oscillates/hunts while staying quiet when cool and
/// ramping up fast when hot or under heavy workload.
pub fn decide_adaptive_fan_mode(inp: &AdaptiveFanInput<'_>) -> Option<FanMode> {
    let critical_temp = inp.temp_c.is_some_and(|t| t >= 93.0);
    if critical_temp {
        return (inp.current_mode != FanMode::Performance && inp.secs_since_change >= 15)
            .then_some(FanMode::Performance);
    }

    if inp.override_active {
        return None;
    }

    let temp_hot = inp.temp_c.is_some_and(|t| t >= inp.hot_temp);
    let workload_heavy = inp.adaptive_by_workload && inp.heavy_streak >= 2;
    let is_busy_workload = inp.workload_state == "heavy" || inp.workload_state == "gaming";

    // 1. Escalate to Performance when CPU is hot (>= hot_temp) or sustained heavy/gaming workload
    if inp.current_mode != FanMode::Performance
        && ((temp_hot && inp.secs_since_change >= 30)
            || (workload_heavy && inp.secs_since_change >= 60))
    {
        return Some(FanMode::Performance);
    }

    let quiet_enter_temp = (inp.normal_temp - 14.0).clamp(48.0, 58.0);
    let quiet_exit_temp = (quiet_enter_temp + 8.0).min(inp.normal_temp);

    // 2. Wake up promptly from Whisper -> Standard when temp crosses deadband or load rises
    if inp.current_mode == FanMode::Whisper && inp.secs_since_change >= 45 {
        let warm_enough = inp.temp_c.is_some_and(|t| t >= quiet_exit_temp);
        if warm_enough || inp.cpu_load >= 38.0 || is_busy_workload {
            return Some(FanMode::Standard);
        }
        return None;
    }

    // 3. Step down Performance -> Standard once cooled & calm (120s cooldown prevents hunting)
    if inp.current_mode == FanMode::Performance
        && inp.secs_since_change >= 120
        && inp.calm_streak >= 2
        && inp.cpu_load <= 45.0
        && inp.temp_c.map(|t| t <= inp.normal_temp).unwrap_or(true)
    {
        return Some(FanMode::Standard);
    }

    // 4. Step down Standard -> Whisper when genuinely cool & light for ~60s (4 ticks)
    if inp.current_mode == FanMode::Standard
        && inp.secs_since_change >= 120
        && !is_busy_workload
        && inp.quiet_streak >= 4
        && inp.cpu_load <= 22.0
        && inp.temp_c.is_some_and(|t| t <= quiet_enter_temp)
    {
        return Some(FanMode::Whisper);
    }

    None
}

fn load_automation_settings() -> AutomationSettings {
    let path = user_data_dir().join("system-automation.json");
    let Ok(raw) = fs::read_to_string(path) else {
        return AutomationSettings::default();
    };
    let val = serde_json::from_str::<serde_json::Value>(&raw).ok();
    let has_fan = val
        .as_ref()
        .and_then(|v| v.get("fanControlMode"))
        .is_some();
    let has_bat = val
        .as_ref()
        .and_then(|v| v.get("batteryControlMode"))
        .is_some();
    let mut cfg: AutomationSettings = serde_json::from_str(&raw).unwrap_or_default();
    // Migrate legacy single `controlMode` cleanly when split fields were not persisted yet
    if !has_fan {
        cfg.fan_control_mode = normalize_control_mode(&cfg.control_mode).to_string();
    }
    if !has_bat {
        cfg.battery_control_mode = normalize_control_mode(&cfg.control_mode).to_string();
    }
    cfg.normalize_modes();
    cfg
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verify_split_fan_and_battery_control_modes() {
        let mut cfg = AutomationSettings::default();
        assert_eq!(cfg.fan_control_mode, "auto");
        assert_eq!(cfg.battery_control_mode, "auto");
        assert_eq!(cfg.control_mode, "auto");

        // Independent Fan=Manual, Battery=Auto
        cfg.fan_control_mode = "manual".to_string();
        cfg.normalize_modes();
        assert!(cfg.fan_is_manual());
        assert!(!cfg.battery_is_manual());
        assert_eq!(cfg.control_mode, "auto");

        // Independent Fan=Auto, Battery=Manual
        cfg.fan_control_mode = "auto".to_string();
        cfg.battery_control_mode = "manual".to_string();
        cfg.normalize_modes();
        assert!(!cfg.fan_is_manual());
        assert!(cfg.battery_is_manual());
        assert_eq!(cfg.control_mode, "auto");

        // Both Manual -> legacy summary becomes manual
        cfg.fan_control_mode = "manual".to_string();
        cfg.normalize_modes();
        assert!(cfg.fan_is_manual());
        assert!(cfg.battery_is_manual());
        assert_eq!(cfg.control_mode, "manual");
    }

    #[test]
    fn verify_ghelper_battery_or_fan_patch_auto_locks_only_target_mode_to_manual() {
        let mut eng = OmniEngine::new();
        eng.settings.fan_control_mode = "auto".to_string();
        eng.settings.battery_control_mode = "auto".to_string();
        eng.settings.normalize_modes();

        // 1. User moves Battery Charge Limit slider in G-Helper -> Battery becomes Manual, Fan stays Auto
        eng.apply_external_ghelper_sync(&UnifiedSyncPatch {
            source: Some("ghelper".to_string()),
            battery_limit: Some(80),
            battery_mode: Some("balanced".to_string()),
            ..UnifiedSyncPatch::default()
        });
        assert_eq!(eng.battery_limit, 80);
        assert_eq!(eng.settings.battery_control_mode, "manual");
        assert_eq!(eng.settings.fan_control_mode, "auto");
        assert!(eng.battery_override_until.is_none());

        // 2. User clicks Silent / Fans+Power in G-Helper -> Fan becomes Manual too
        eng.apply_external_ghelper_sync(&UnifiedSyncPatch {
            source: Some("ghelper".to_string()),
            fan_mode: Some("whisper".to_string()),
            ..UnifiedSyncPatch::default()
        });
        assert_eq!(eng.fan_mode, FanMode::Whisper);
        assert_eq!(eng.settings.fan_control_mode, "manual");
        assert_eq!(eng.settings.battery_control_mode, "manual");
        assert_eq!(eng.settings.control_mode, "manual");
        assert!(eng.fan_override_until.is_none());
    }

    #[test]
    fn verify_three_tier_adaptive_fan_transitions_and_deadband() {
        // 1. Standard -> Whisper after 4 cool/light ticks (<= 58C, <= 22% CPU, cooldown >= 120s)
        let to_whisper = decide_adaptive_fan_mode(&AdaptiveFanInput {
            current_mode: FanMode::Standard,
            temp_c: Some(53.0),
            cpu_load: 12.0,
            workload_state: "idle",
            adaptive_by_workload: true,
            hot_temp: 85.0,
            normal_temp: 72.0,
            heavy_streak: 0,
            calm_streak: 6,
            quiet_streak: 4,
            override_active: false,
            secs_since_change: 150,
        });
        assert_eq!(to_whisper, Some(FanMode::Whisper));

        // 2. Hysteresis deadband: at 62C & 25% CPU while in Whisper, stay Whisper (no hunting!)
        let hold_whisper = decide_adaptive_fan_mode(&AdaptiveFanInput {
            current_mode: FanMode::Whisper,
            temp_c: Some(62.0),
            cpu_load: 25.0,
            workload_state: "normal",
            adaptive_by_workload: true,
            hot_temp: 85.0,
            normal_temp: 72.0,
            heavy_streak: 0,
            calm_streak: 4,
            quiet_streak: 0,
            override_active: false,
            secs_since_change: 80,
        });
        assert_eq!(hold_whisper, None);

        // 3. Whisper -> Standard once temp crosses exit threshold (>= 66C) or CPU >= 38%
        let wake_standard = decide_adaptive_fan_mode(&AdaptiveFanInput {
            current_mode: FanMode::Whisper,
            temp_c: Some(67.0),
            cpu_load: 30.0,
            workload_state: "normal",
            adaptive_by_workload: true,
            hot_temp: 85.0,
            normal_temp: 72.0,
            heavy_streak: 0,
            calm_streak: 2,
            quiet_streak: 0,
            override_active: false,
            secs_since_change: 50,
        });
        assert_eq!(wake_standard, Some(FanMode::Standard));

        // 4. Whisper/Standard -> Performance rapidly when CPU hits hot_temp (>= 85C)
        let to_perf = decide_adaptive_fan_mode(&AdaptiveFanInput {
            current_mode: FanMode::Whisper,
            temp_c: Some(86.0),
            cpu_load: 75.0,
            workload_state: "heavy",
            adaptive_by_workload: true,
            hot_temp: 85.0,
            normal_temp: 72.0,
            heavy_streak: 1,
            calm_streak: 0,
            quiet_streak: 0,
            override_active: false,
            secs_since_change: 35,
        });
        assert_eq!(to_perf, Some(FanMode::Performance));

        // 5. Performance -> Standard first (never drops straight to Whisper in one jump)
        let cool_down = decide_adaptive_fan_mode(&AdaptiveFanInput {
            current_mode: FanMode::Performance,
            temp_c: Some(54.0),
            cpu_load: 10.0,
            workload_state: "idle",
            adaptive_by_workload: true,
            hot_temp: 85.0,
            normal_temp: 72.0,
            heavy_streak: 0,
            calm_streak: 5,
            quiet_streak: 5,
            override_active: false,
            secs_since_change: 130,
        });
        assert_eq!(cool_down, Some(FanMode::Standard));
    }
}

fn load_hardware_state() -> PersistedHardwareState {
    let path = user_data_dir().join("hardware-state.json");
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn load_myasus_state() -> MyAsusState {
    let path = user_data_dir().join("myasus-state.json");
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}
