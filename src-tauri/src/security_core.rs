//! Centralized Native Rust Security Core (`ActionExecutionService`).
//! Every mutating hardware, scheduler, MCP, CLI, or system action flows through
//! one unified policy gate:
//!   1. Strict input schema validation (zero silent fallback on invalid hardware args)
//!   2. Central risk classification (`read-only` | `low` | `medium` | `high`)
//!   3. Blacklist check (universal)
//!   4. Global pause check
//!   5. Manual override check (protects user control against background automation)
//!   6. Cooldown check (prevents rapid automation thrashing)
//!   7. Universal dry-run enforcement (simulated preview, zero side effects)
//!   8. High-risk explicit approval enforcement
//!   9. Persistent structured audit log (`%APPDATA%\omni-assistant\action-audit.json`)

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use chrono::Utc;
use serde::{Deserialize, Serialize};

use crate::asus_acpi::{BatteryMode, FanMode};
use crate::settings::user_data_dir;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ActionRisk {
    ReadOnly,
    Low,
    Medium,
    High,
}

impl ActionRisk {
    pub fn as_str(self) -> &'static str {
        match self {
            ActionRisk::ReadOnly => "read-only",
            ActionRisk::Low => "low",
            ActionRisk::Medium => "medium",
            ActionRisk::High => "high",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[allow(dead_code)]
pub enum ActionSource {
    UserPanel,
    Chat,
    Scheduler,
    Workflow,
    BackgroundAuto,
    Ipc,
}

impl ActionSource {
    pub fn as_str(self) -> &'static str {
        match self {
            ActionSource::UserPanel => "user_panel",
            ActionSource::Chat => "chat",
            ActionSource::Scheduler => "scheduler",
            ActionSource::Workflow => "workflow",
            ActionSource::BackgroundAuto => "background_auto",
            ActionSource::Ipc => "ipc",
        }
    }

    pub fn is_automated(self) -> bool {
        matches!(
            self,
            ActionSource::Scheduler | ActionSource::Workflow | ActionSource::BackgroundAuto
        )
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SafetySettings {
    pub paused: bool,
    pub dry_run: bool,
    pub manual_override: bool,
    pub whitelist_processes: Vec<String>,
    pub blacklisted_actions: Vec<String>,
}

impl Default for SafetySettings {
    fn default() -> Self {
        Self {
            paused: false,
            dry_run: false,
            manual_override: false,
            whitelist_processes: vec![
                "System".to_string(),
                "explorer".to_string(),
                "Code".to_string(),
                "chrome".to_string(),
                "msedge".to_string(),
                "powershell".to_string(),
                "cmd".to_string(),
                "omni-assistant-rust".to_string(),
            ],
            blacklisted_actions: vec![
                "killSystemProcess".to_string(),
                "formatDisk".to_string(),
                "restartWindows".to_string(),
                "deleteFiles".to_string(),
            ],
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SafetySettingsPatch {
    pub paused: Option<bool>,
    pub dry_run: Option<bool>,
    pub manual_override: Option<bool>,
    pub whitelist_processes: Option<Vec<String>>,
    pub blacklisted_actions: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionAuditEntry {
    pub action: String,
    pub status: String, // "allowed" | "blocked" | "dry-run" | "failed" | "success"
    pub reason: String,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub risk: String,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ActionDecision {
    Allow,
    DryRun(String),
    Deny(String),
}

/// Central policy risk registry — single source of truth across Chat, Scheduler, IPC, and Panel.
pub fn classify_action_risk(action: &str) -> ActionRisk {
    match action {
        // Read-only introspection
        "get_system_status"
        | "get_laptop_health"
        | "inspect_task_manager"
        | "list_installed_apps"
        | "list_scheduled_tasks"
        | "read_clipboard"
        | "list_memory_notes"
        | "concat_list_tools"
        | "figcraft_list_tools"
        | "analyze_screen" => ActionRisk::ReadOnly,

        // Low-risk UI / notes / launchers / notifications
        "notify"
        | "show_notification"
        | "save_memory_note"
        | "open_ghelper"
        | "open_myasus"
        | "open_pc_manager"
        | "open_task_manager"
        | "open_ai_studio_camera"
        | "open_custom_tool"
        | "sync_ghelper"
        | "create_scheduled_task"
        | "delete_scheduled_task"
        | "record_maintenance_done" => ActionRisk::Low,

        // High-risk destructive or persistent OS changes (require explicit user approval)
        "end_process"
        | "clean_temp_files"
        | "disable_startup_app"
        | "uninstall_app"
        | "set_windows_startup"
        | "killSystemProcess"
        | "formatDisk"
        | "restartWindows"
        | "deleteFiles" => ActionRisk::High,

        // Medium-risk hardware / system state mutations & external tool operators
        _ => ActionRisk::Medium,
    }
}

/* ============================================================================
 * Strict Parameter Validators (Reject Invalid Inputs — Never Silent Fallback!)
 * ============================================================================ */

pub fn validate_fan_mode(raw: &str) -> Result<FanMode, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "whisper" | "silent" | "quiet" | "senyap" => Ok(FanMode::Whisper),
        "standard" | "balanced" | "normal" => Ok(FanMode::Standard),
        "performance" | "turbo" => Ok(FanMode::Performance),
        other => Err(format!(
            "Mode kipas '{other}' tidak valid. Gunakan: whisper, standard, atau performance."
        )),
    }
}

pub fn validate_battery_mode(raw: &str) -> Result<BatteryMode, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "full" | "100" => Ok(BatteryMode::Full),
        "balanced" | "80" => Ok(BatteryMode::Balanced),
        "lifespan" | "60" => Ok(BatteryMode::Lifespan),
        other => Err(format!(
            "Mode baterai '{other}' tidak valid. Gunakan: full, balanced, atau lifespan."
        )),
    }
}

pub fn validate_duration_minutes(raw: Option<u64>, default_mins: u32) -> Result<u32, String> {
    match raw {
        None => Ok(default_mins),
        Some(v) if (5..=720).contains(&v) => Ok(v as u32),
        Some(v) => Err(format!(
            "Durasi {v} menit tidak valid. Rentang yang diizinkan adalah 5 sampai 720 menit."
        )),
    }
}

pub fn validate_refresh_rate(raw: Option<u64>) -> Result<u32, String> {
    match raw {
        Some(hz) if (30..=480).contains(&hz) => Ok(hz as u32),
        Some(hz) => Err(format!(
            "Refresh rate {hz} Hz tidak valid. Gunakan angka antara 30 dan 480 Hz (mis. 60 atau 120)."
        )),
        None => Err("Parameter 'hz' wajib diisi (mis. 60 atau 120).".to_string()),
    }
}

pub fn validate_control_mode(raw: &str) -> Result<&'static str, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "auto" | "otomatis" => Ok("auto"),
        "manual" => Ok("manual"),
        other => Err(format!(
            "Mode kontrol '{other}' tidak valid. Gunakan: auto atau manual."
        )),
    }
}

pub fn validate_maintenance_id(raw: &str) -> Result<&'static str, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "fan_cleaning" => Ok("fan_cleaning"),
        "thermal_paste" => Ok("thermal_paste"),
        "storage_cleanup" => Ok("storage_cleanup"),
        "system_updates" => Ok("system_updates"),
        "battery_care" => Ok("battery_care"),
        other => Err(format!(
            "ID perawatan '{other}' tidak valid. Pilih salah satu: fan_cleaning, thermal_paste, storage_cleanup, system_updates, battery_care."
        )),
    }
}

pub fn validate_battery_limit(limit: u32) -> Result<u32, String> {
    if (40..=100).contains(&limit) {
        Ok(limit)
    } else {
        Err(format!(
            "Batas cas baterai {limit}% tidak valid. Rentang yang diizinkan adalah 40% sampai 100%."
        ))
    }
}

/* ============================================================================
 * SecurityCore Service
 * ============================================================================ */

pub struct SecurityCore {
    settings: SafetySettings,
    logs: Vec<ActionAuditEntry>,
    cooldowns: HashMap<String, Instant>,
    persist_dir: Option<PathBuf>,
}

impl SecurityCore {
    pub fn new() -> Self {
        let dir = user_data_dir();
        let settings = fs::read_to_string(dir.join("safety-settings.json"))
            .ok()
            .and_then(|s| serde_json::from_str::<SafetySettings>(&s).ok())
            .unwrap_or_default();
        let logs = fs::read_to_string(dir.join("action-audit.json"))
            .ok()
            .and_then(|s| serde_json::from_str::<Vec<ActionAuditEntry>>(&s).ok())
            .unwrap_or_default();

        Self {
            settings,
            logs,
            cooldowns: HashMap::new(),
            persist_dir: Some(dir),
        }
    }

    #[cfg(test)]
    pub fn new_in_memory(settings: SafetySettings) -> Self {
        Self {
            settings,
            logs: Vec::new(),
            cooldowns: HashMap::new(),
            persist_dir: None,
        }
    }

    pub fn get_settings(&self) -> SafetySettings {
        self.settings.clone()
    }

    pub fn update_settings(&mut self, patch: SafetySettingsPatch) -> SafetySettings {
        if let Some(v) = patch.paused {
            self.settings.paused = v;
        }
        if let Some(v) = patch.dry_run {
            self.settings.dry_run = v;
        }
        if let Some(v) = patch.manual_override {
            self.settings.manual_override = v;
        }
        if let Some(v) = patch.whitelist_processes {
            self.settings.whitelist_processes = v;
        }
        if let Some(v) = patch.blacklisted_actions {
            self.settings.blacklisted_actions = v;
        }
        self.save_settings();
        self.settings.clone()
    }

    pub fn get_logs(&self) -> Vec<ActionAuditEntry> {
        self.logs.clone()
    }

    fn save_settings(&self) {
        if let Some(ref dir) = self.persist_dir {
            if let Ok(json) = serde_json::to_string_pretty(&self.settings) {
                let _ = fs::write(dir.join("safety-settings.json"), json);
            }
        }
    }

    fn save_logs(&self) {
        if let Some(ref dir) = self.persist_dir {
            if let Ok(json) = serde_json::to_string_pretty(&self.logs) {
                let _ = fs::write(dir.join("action-audit.json"), json);
            }
        }
    }

    fn push_log(
        &mut self,
        action: &str,
        source: ActionSource,
        risk: ActionRisk,
        status: &str,
        reason: impl Into<String>,
    ) {
        self.logs.push(ActionAuditEntry {
            action: action.to_string(),
            status: status.to_string(),
            reason: reason.into(),
            source: source.as_str().to_string(),
            risk: risk.as_str().to_string(),
            created_at: Utc::now().to_rfc3339(),
        });
        if self.logs.len() > 300 {
            let drain = self.logs.len() - 300;
            self.logs.drain(0..drain);
        }
        self.save_logs();
    }

    /// Central authorization gate invoked before executing ANY action.
    pub fn authorize(
        &mut self,
        action: &str,
        source: ActionSource,
        cooldown_secs: u64,
        has_explicit_approval: bool,
    ) -> ActionDecision {
        let risk = classify_action_risk(action);

        // 1. Universal Blacklist (never bypassed by any source)
        if self
            .settings
            .blacklisted_actions
            .iter()
            .any(|b| b.eq_ignore_ascii_case(action))
        {
            let msg = format!("Action '{action}' masuk daftar blacklist keamanan.");
            self.push_log(action, source, risk, "blocked", &msg);
            return ActionDecision::Deny(msg);
        }

        // Read-only actions are always allowed (unless explicitly blacklisted above)
        if risk == ActionRisk::ReadOnly {
            return ActionDecision::Allow;
        }

        // 2. Global Pause (blocks all non-ReadOnly actions except explicit panel user toggles)
        if self.settings.paused && source != ActionSource::UserPanel {
            let msg = format!(
                "Safety Guard sedang Pause; action '{action}' ({}) diblokir.",
                source.as_str()
            );
            self.push_log(action, source, risk, "blocked", &msg);
            return ActionDecision::Deny(msg);
        }

        // 3. Manual Override (blocks background automation & scheduler from overriding user)
        if self.settings.manual_override && source.is_automated() {
            let msg = format!(
                "Manual override aktif; otomasi '{action}' ({}) ditahan.",
                source.as_str()
            );
            self.push_log(action, source, risk, "blocked", &msg);
            return ActionDecision::Deny(msg);
        }

        // 4. High-risk actions require explicit user approval (never silent execution from AI/Scheduler/IPC)
        if risk == ActionRisk::High && !has_explicit_approval && source != ActionSource::UserPanel {
            let msg = format!(
                "Action berisiko tinggi '{action}' memerlukan persetujuan eksplisit pengguna terlebih dahulu."
            );
            self.push_log(action, source, risk, "blocked", &msg);
            return ActionDecision::Deny(msg);
        }

        // 5. Cooldown enforcement for automated/agent actions
        if cooldown_secs > 0 && source != ActionSource::UserPanel {
            let key = format!("{}:{}", source.as_str(), action);
            if let Some(last) = self.cooldowns.get(&key) {
                let elapsed = last.elapsed();
                if elapsed < Duration::from_secs(cooldown_secs) {
                    let rem = cooldown_secs.saturating_sub(elapsed.as_secs()).max(1);
                    let msg = format!(
                        "Cooldown '{action}' masih aktif ({rem} detik tersisa)."
                    );
                    self.push_log(action, source, risk, "blocked", &msg);
                    return ActionDecision::Deny(msg);
                }
            }
        }

        // 6. Universal Dry-Run enforcement (applies to Chat, Scheduler, Workflow, BackgroundAuto, IPC)
        if self.settings.dry_run && source != ActionSource::UserPanel {
            let msg = format!(
                "[Dry-Run] Simulasi '{action}' (risk: {}, source: {}) — tidak ada perubahan nyata dilakukan.",
                risk.as_str(),
                source.as_str()
            );
            self.push_log(action, source, risk, "dry-run", &msg);
            return ActionDecision::DryRun(msg);
        }

        // Record cooldown timestamp on allow
        if cooldown_secs > 0 && source != ActionSource::UserPanel {
            let key = format!("{}:{}", source.as_str(), action);
            self.cooldowns.insert(key, Instant::now());
        }

        self.push_log(action, source, risk, "allowed", "Diizinkan oleh Security Core.");
        ActionDecision::Allow
    }

    pub fn record_outcome(
        &mut self,
        action: &str,
        source: ActionSource,
        ok: bool,
        reason: impl Into<String>,
    ) {
        let risk = classify_action_risk(action);
        self.push_log(
            action,
            source,
            risk,
            if ok { "success" } else { "failed" },
            reason,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_blacklist_pause_manual_override_dry_run_and_cooldown() {
        // 1. Blacklist blocks even UserPanel
        let mut core = SecurityCore::new_in_memory(SafetySettings {
            blacklisted_actions: vec!["set_fan_mode".to_string()],
            ..SafetySettings::default()
        });
        assert!(matches!(
            core.authorize("set_fan_mode", ActionSource::UserPanel, 0, false),
            ActionDecision::Deny(_)
        ));

        // 2. Pause blocks Chat & Scheduler uniformly
        let mut core = SecurityCore::new_in_memory(SafetySettings {
            paused: true,
            ..SafetySettings::default()
        });
        assert!(matches!(
            core.authorize("set_fan_mode", ActionSource::Chat, 0, false),
            ActionDecision::Deny(_)
        ));
        assert!(matches!(
            core.authorize("set_battery_mode", ActionSource::Scheduler, 0, false),
            ActionDecision::Deny(_)
        ));
        // Read-only still allowed while paused
        assert_eq!(
            core.authorize("get_system_status", ActionSource::Chat, 0, false),
            ActionDecision::Allow
        );

        // 3. Dry-run intercepts Chat & Scheduler without executing
        let mut core = SecurityCore::new_in_memory(SafetySettings {
            dry_run: true,
            ..SafetySettings::default()
        });
        assert!(matches!(
            core.authorize("set_fan_mode", ActionSource::Chat, 0, false),
            ActionDecision::DryRun(_)
        ));
        assert!(matches!(
            core.authorize("set_battery_mode", ActionSource::Scheduler, 0, false),
            ActionDecision::DryRun(_)
        ));
        assert_eq!(core.get_logs().last().unwrap().status, "dry-run");

        // 4. Manual override blocks automated sources but allows explicit Chat
        let mut core = SecurityCore::new_in_memory(SafetySettings {
            manual_override: true,
            ..SafetySettings::default()
        });
        assert!(matches!(
            core.authorize("set_fan_mode", ActionSource::Scheduler, 0, false),
            ActionDecision::Deny(_)
        ));
        assert_eq!(
            core.authorize("set_fan_mode", ActionSource::Chat, 0, false),
            ActionDecision::Allow
        );

        // 5. High-risk requires explicit approval
        let mut core = SecurityCore::new_in_memory(SafetySettings::default());
        assert!(matches!(
            core.authorize("end_process", ActionSource::Chat, 0, false),
            ActionDecision::Deny(_)
        ));
        assert_eq!(
            core.authorize("end_process", ActionSource::Chat, 0, true),
            ActionDecision::Allow
        );

        // 6. Cooldown blocks rapid duplicate invocations
        let mut core = SecurityCore::new_in_memory(SafetySettings::default());
        assert_eq!(
            core.authorize("boost_pc", ActionSource::Chat, 30, false),
            ActionDecision::Allow
        );
        assert!(matches!(
            core.authorize("boost_pc", ActionSource::Chat, 30, false),
            ActionDecision::Deny(_)
        ));
    }

    #[test]
    fn strict_validators_reject_invalid_hardware_inputs() {
        assert_eq!(validate_fan_mode("performance"), Ok(FanMode::Performance));
        assert_eq!(validate_fan_mode("whisper"), Ok(FanMode::Whisper));
        assert!(validate_fan_mode("overdrive_invalid").is_err());

        assert_eq!(validate_battery_mode("balanced"), Ok(BatteryMode::Balanced));
        assert!(validate_battery_mode("supercharge").is_err());

        assert_eq!(validate_duration_minutes(Some(60), 60), Ok(60));
        assert!(validate_duration_minutes(Some(2), 60).is_err());
        assert!(validate_duration_minutes(Some(9999), 60).is_err());

        assert_eq!(validate_refresh_rate(Some(120)), Ok(120));
        assert!(validate_refresh_rate(Some(15)).is_err());
        assert!(validate_refresh_rate(None).is_err());

        assert_eq!(validate_maintenance_id("thermal_paste"), Ok("thermal_paste"));
        assert!(validate_maintenance_id("invalid_item").is_err());

        assert_eq!(validate_control_mode("auto"), Ok("auto"));
        assert!(validate_control_mode("semi").is_err());

        assert_eq!(validate_battery_limit(80), Ok(80));
        assert!(validate_battery_limit(20).is_err());
        assert!(validate_battery_limit(105).is_err());
    }
}
