//! Native Rust Smart Task Scheduler (100% compatible with Electron's `scheduled-tasks.json`).
//! Supports conditional hardware triggers (`battery_gte`, `battery_lte`, `ram_gte`, `cpu_temp_gte`,
//! `power_plugged`, `power_unplugged`, `timer`), optional delay countdowns, repeat rules,
//! natural Bahasa Indonesia rule parsing, and live `assistant:task-notice` events.

use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use chrono::{DateTime, Duration as ChronoDuration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::Emitter;

use crate::security_core::{self, ActionDecision, ActionSource, SecurityCore};
use crate::settings::{user_data_dir, OmniEngine};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledTask {
    pub id: String,
    pub title: String,
    pub trigger_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub threshold: Option<f64>,
    #[serde(default)]
    pub delay_minutes: u32,
    pub action_type: String,
    #[serde(default)]
    pub action_args: Value,
    #[serde(default)]
    pub repeat: bool,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_watching")]
    pub status: String,
    #[serde(default)]
    pub waiting_reset: bool,
    #[serde(default)]
    pub condition_met_at: Option<String>,
    #[serde(default)]
    pub execute_at: Option<String>,
    #[serde(default)]
    pub last_run_at: Option<String>,
    #[serde(default)]
    pub last_result: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateScheduledTaskInput {
    pub title: Option<String>,
    pub trigger_type: String,
    pub threshold: Option<f64>,
    pub delay_minutes: Option<u32>,
    pub action_type: String,
    pub action_args: Option<Value>,
    pub repeat: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskNoticePayload {
    pub id: String,
    pub task_id: String,
    pub message: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteTaskResult {
    pub removed: usize,
    pub remaining: Vec<ScheduledTask>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingBatteryTarget {
    pub id: String,
    pub threshold: f64,
    pub title: String,
}

fn default_true() -> bool {
    true
}

fn default_watching() -> String {
    "watching".to_string()
}

fn tasks_file_path() -> PathBuf {
    user_data_dir().join("scheduled-tasks.json")
}

fn format_battery_label(mode: &str) -> &'static str {
    match mode {
        "balanced" => "Balanced (80%)",
        "lifespan" => "Maximum Lifespan (60%)",
        "full" => "Full Capacity (100%)",
        _ => "Balanced (80%)",
    }
}

fn build_default_title(input: &CreateScheduledTaskInput, eff_delay: u32) -> String {
    let trigger_text = match input.trigger_type.as_str() {
        "battery_gte" => format!("Saat baterai >= {}%", input.threshold.unwrap_or(100.0).round() as i32),
        "battery_lte" => format!("Saat baterai <= {}%", input.threshold.unwrap_or(20.0).round() as i32),
        "ram_gte" => format!("Saat RAM >= {}%", input.threshold.unwrap_or(85.0).round() as i32),
        "cpu_temp_gte" => format!("Saat suhu CPU >= {}°C", input.threshold.unwrap_or(85.0).round() as i32),
        "power_plugged" => "Saat charger dicolok".to_string(),
        "power_unplugged" => "Saat charger dicabut".to_string(),
        _ => format!("Setelah {eff_delay} menit"),
    };

    let wait_text = if input.trigger_type != "timer" && eff_delay > 0 {
        format!(" tunggu {eff_delay} menit lalu")
    } else {
        String::new()
    };

    let args = input.action_args.as_ref();
    let action_text = match input.action_type.as_str() {
        "set_battery_mode" => format!(
            "ubah baterai ke {}",
            format_battery_label(args.and_then(|v| v["mode"].as_str()).unwrap_or("balanced"))
        ),
        "set_fan_mode" => format!(
            "ubah kipas ke {}",
            args.and_then(|v| v["mode"].as_str()).unwrap_or("standard")
        ),
        "set_samsung_mode" => format!(
            "ubah SSD Samsung ke {}",
            args.and_then(|v| v["mode"].as_str()).unwrap_or("balanced")
        ),
        "free_memory_safe" => "ringankan RAM aman".to_string(),
        "set_profile" => format!(
            "ubah profil ke {}",
            args.and_then(|v| v["profile"].as_str()).unwrap_or("Otomatis")
        ),
        _ => format!(
            "ingatkan: {}",
            args.and_then(|v| v["message"].as_str()).unwrap_or("Waktunya cek PC")
        ),
    };

    format!("{trigger_text},{wait_text} {action_text}")
}

pub struct TaskScheduler {
    tasks: Vec<ScheduledTask>,
}

impl TaskScheduler {
    pub fn new() -> Self {
        let mut sched = Self { tasks: Vec::new() };
        sched.load();
        sched
    }

    fn load(&mut self) {
        let raw_list: Vec<ScheduledTask> = fs::read_to_string(tasks_file_path())
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();

        // Deduplicate stale active battery_gte / battery_lte -> set_battery_mode rules
        let mut seen = HashSet::new();
        let mut deduped = Vec::with_capacity(raw_list.len());
        let mut changed = false;
        for item in raw_list {
            let is_active_bat = item.enabled
                && (item.status == "watching" || item.status == "waiting_delay")
                && (item.trigger_type == "battery_gte" || item.trigger_type == "battery_lte")
                && item.action_type == "set_battery_mode";
            if is_active_bat {
                if !seen.insert(item.trigger_type.clone()) {
                    changed = true;
                    continue;
                }
            }
            deduped.push(item);
        }
        self.tasks = deduped;
        if changed {
            self.save();
        }
    }

    fn save(&self) {
        if let Ok(json) = serde_json::to_string_pretty(&self.tasks) {
            let _ = fs::write(tasks_file_path(), json);
        }
    }

    pub fn list(&self) -> Vec<ScheduledTask> {
        self.tasks.clone()
    }

    pub fn pending_high_battery_target(&self) -> Option<PendingBatteryTarget> {
        self.tasks
            .iter()
            .find(|t| {
                t.enabled
                    && (t.status == "watching" || t.status == "waiting_delay")
                    && t.trigger_type == "battery_gte"
                    && t.threshold.unwrap_or(100.0) > 80.0
            })
            .map(|t| PendingBatteryTarget {
                id: t.id.clone(),
                threshold: t.threshold.unwrap_or(100.0),
                title: t.title.clone(),
            })
    }

    pub fn create(&mut self, input: CreateScheduledTaskInput) -> ScheduledTask {
        let now = Utc::now();
        let raw_delay = input.delay_minutes.unwrap_or(0).min(24 * 60);
        let is_timer = input.trigger_type == "timer";
        let eff_delay = if is_timer { raw_delay.max(1) } else { raw_delay };

        let threshold = match input.threshold {
            Some(v) if v.is_finite() => Some(v),
            _ => match input.trigger_type.as_str() {
                "battery_gte" => Some(100.0),
                "battery_lte" => Some(20.0),
                "ram_gte" => Some(85.0),
                "cpu_temp_gte" => Some(85.0),
                _ => None,
            },
        };

        let title = input
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| build_default_title(&input, eff_delay));

        let task = ScheduledTask {
            id: format!("task-{:x}-{}", now.timestamp_millis(), self.tasks.len() + 1),
            title,
            trigger_type: input.trigger_type.clone(),
            threshold,
            delay_minutes: eff_delay,
            action_type: input.action_type.clone(),
            action_args: input.action_args.unwrap_or_else(|| json!({})),
            repeat: if is_timer { false } else { input.repeat.unwrap_or(false) },
            enabled: true,
            status: if is_timer {
                "waiting_delay".to_string()
            } else {
                "watching".to_string()
            },
            waiting_reset: false,
            condition_met_at: if is_timer { Some(now.to_rfc3339()) } else { None },
            execute_at: if is_timer {
                Some((now + ChronoDuration::minutes(eff_delay as i64)).to_rfc3339())
            } else {
                None
            },
            last_run_at: None,
            last_result: None,
            created_at: now.to_rfc3339(),
        };

        // Deduplicate conflicting active battery_gte/battery_lte battery-mode rules
        if (task.trigger_type == "battery_gte" || task.trigger_type == "battery_lte")
            && task.action_type == "set_battery_mode"
        {
            self.tasks.retain(|existing| {
                !(existing.enabled
                    && (existing.status == "watching" || existing.status == "waiting_delay")
                    && existing.trigger_type == task.trigger_type
                    && existing.action_type == "set_battery_mode")
            });
        }

        self.tasks.insert(0, task.clone());
        self.tasks.truncate(40);
        self.save();
        task
    }

    pub fn toggle(&mut self, id: &str, enabled: bool) -> Option<ScheduledTask> {
        let task = self.tasks.iter_mut().find(|t| t.id == id)?;
        task.enabled = enabled;
        if !enabled {
            task.status = "paused".to_string();
        } else if task.trigger_type == "timer" {
            let now = Utc::now();
            task.status = "waiting_delay".to_string();
            task.condition_met_at = Some(now.to_rfc3339());
            task.execute_at =
                Some((now + ChronoDuration::minutes(task.delay_minutes.max(1) as i64)).to_rfc3339());
        } else {
            task.status = "watching".to_string();
            task.waiting_reset = false;
            task.condition_met_at = None;
            task.execute_at = None;
        }
        let cloned = task.clone();
        self.save();
        Some(cloned)
    }

    pub fn delete(&mut self, id: &str) -> DeleteTaskResult {
        let before = self.tasks.len();
        if id.eq_ignore_ascii_case("all") {
            self.tasks.clear();
        } else {
            self.tasks.retain(|t| t.id != id);
        }
        let removed = before.saturating_sub(self.tasks.len());
        self.save();
        DeleteTaskResult {
            removed,
            remaining: self.tasks.clone(),
        }
    }

    /// Evaluate all enabled scheduled tasks against current hardware telemetry.
    /// Every action flows through the centralized SecurityCore (enforcing pause,
    /// dry-run, blacklist, manual override, cooldown, and persistent audit logging).
    pub fn evaluate_tick(
        &mut self,
        engine: &Arc<Mutex<OmniEngine>>,
        security: &Arc<Mutex<SecurityCore>>,
        app: Option<&tauri::AppHandle>,
    ) -> Vec<TaskNoticePayload> {
        let has_active = self.tasks.iter().any(|t| {
            t.enabled && (t.status == "watching" || t.status == "waiting_delay")
        });
        if !has_active {
            return Vec::new();
        }

        // Snapshot current hardware metrics once
        let (battery_pct, on_battery, ram_pct, cpu_temp) = {
            if let Ok(mut eng) = engine.lock() {
                let st = eng.get_status();
                (
                    st.battery_percent.map(|p| p as f64),
                    st.on_battery,
                    st.memory_used_percent as f64,
                    st.temperature_celsius,
                )
            } else {
                return Vec::new();
            }
        };

        let now = Utc::now();
        let mut notices = Vec::new();
        let mut dirty = false;

        for task in &mut self.tasks {
            if !task.enabled || (task.status != "watching" && task.status != "waiting_delay") {
                continue;
            }

            // Expire stale waiting_delay tasks that missed their window by > 12 hours
            if task.status == "waiting_delay" {
                if let Some(exec_dt) = task
                    .execute_at
                    .as_deref()
                    .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                    .map(|d| d.with_timezone(&Utc))
                {
                    if now - exec_dt > ChronoDuration::hours(12) {
                        task.status = "failed".to_string();
                        task.enabled = false;
                        task.condition_met_at = None;
                        task.execute_at = None;
                        task.last_result = Some(
                            "Jadwal kedaluwarsa (>12 jam melewati waktu eksekusi saat aplikasi mati).".to_string(),
                        );
                        dirty = true;
                        continue;
                    }
                }
            }

            // Evaluate trigger condition
            let cond_met = match task.trigger_type.as_str() {
                "battery_gte" => battery_pct.is_some_and(|p| p >= task.threshold.unwrap_or(100.0)),
                "battery_lte" => battery_pct.is_some_and(|p| p <= task.threshold.unwrap_or(20.0)),
                "ram_gte" => ram_pct >= task.threshold.unwrap_or(85.0),
                "cpu_temp_gte" => cpu_temp.is_some_and(|t| (t as f64) >= task.threshold.unwrap_or(85.0)),
                "power_plugged" => !on_battery,
                "power_unplugged" => on_battery,
                "timer" => true,
                _ => false,
            };

            if task.waiting_reset {
                if !cond_met {
                    task.waiting_reset = false;
                    dirty = true;
                }
                continue;
            }

            if task.status == "watching" {
                if !cond_met {
                    continue;
                }
                task.condition_met_at = Some(now.to_rfc3339());
                if task.delay_minutes > 0 {
                    let exec_at = now + ChronoDuration::minutes(task.delay_minutes as i64);
                    task.execute_at = Some(exec_at.to_rfc3339());
                    task.status = "waiting_delay".to_string();
                    dirty = true;
                    let msg = format!(
                        "⏱️ Kondisi terpenuhi untuk '{}'. Menunggu {} menit sebelum menjalankan aksi.",
                        task.title, task.delay_minutes
                    );
                    notices.push(emit_notice(app, &task.id, msg));
                    continue;
                }
                // Delay == 0: execute via SecurityCore
                match execute_task_action(engine, security, task) {
                    TaskExecOutcome::Deferred(reason) => {
                        task.last_result = Some(reason);
                        dirty = true;
                    }
                    TaskExecOutcome::Simulated(res_msg) => {
                        finish_task_execution(task, now, true, &res_msg);
                        dirty = true;
                        notices.push(emit_notice(
                            app,
                            &task.id,
                            format!("🧪 [Dry-Run] {} -> {}", task.title, res_msg),
                        ));
                    }
                    TaskExecOutcome::Executed(ok, res_msg) => {
                        finish_task_execution(task, now, ok, &res_msg);
                        dirty = true;
                        notices.push(emit_notice(
                            app,
                            &task.id,
                            format!("{} Tugas otomatis: {} -> {}", if ok { "✅" } else { "⚠️" }, task.title, res_msg),
                        ));
                    }
                }
            } else if task.status == "waiting_delay" {
                let due = task
                    .execute_at
                    .as_deref()
                    .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                    .map(|dt| now >= dt.with_timezone(&Utc))
                    .unwrap_or(true);
                if !due {
                    continue;
                }
                match execute_task_action(engine, security, task) {
                    TaskExecOutcome::Deferred(reason) => {
                        // Do NOT spam retry every 15s while globally paused; mark waiting_approval/paused reason cleanly
                        if task.last_result.as_deref() != Some(reason.as_str()) {
                            task.last_result = Some(reason);
                            dirty = true;
                        }
                    }
                    TaskExecOutcome::Simulated(res_msg) => {
                        finish_task_execution(task, now, true, &res_msg);
                        dirty = true;
                        notices.push(emit_notice(
                            app,
                            &task.id,
                            format!("🧪 [Dry-Run] {} -> {}", task.title, res_msg),
                        ));
                    }
                    TaskExecOutcome::Executed(ok, res_msg) => {
                        finish_task_execution(task, now, ok, &res_msg);
                        dirty = true;
                        notices.push(emit_notice(
                            app,
                            &task.id,
                            format!("{} Tugas otomatis selesai: {} -> {}", if ok { "✅" } else { "⚠️" }, task.title, res_msg),
                        ));
                    }
                }
            }
        }

        if dirty {
            self.save();
        }
        notices
    }
}

enum TaskExecOutcome {
    Deferred(String),
    Simulated(String),
    Executed(bool, String),
}

fn finish_task_execution(task: &mut ScheduledTask, now: DateTime<Utc>, ok: bool, res_msg: &str) {
    task.last_run_at = Some(now.to_rfc3339());
    task.last_result = Some(res_msg.to_string());
    task.condition_met_at = None;
    task.execute_at = None;
    if task.repeat && task.trigger_type != "timer" {
        task.status = "watching".to_string();
        task.waiting_reset = true;
    } else {
        task.status = if ok { "completed".to_string() } else { "failed".to_string() };
        task.enabled = false;
    }
}

fn emit_notice(app: Option<&tauri::AppHandle>, task_id: &str, message: String) -> TaskNoticePayload {
    let payload = TaskNoticePayload {
        id: format!("notice-{}", Utc::now().timestamp_millis()),
        task_id: task_id.to_string(),
        message,
        created_at: Utc::now().to_rfc3339(),
    };
    if let Some(handle) = app {
        let _ = handle.emit("assistant:task-notice", &payload);
    }
    payload
}

fn execute_task_action(
    engine: &Arc<Mutex<OmniEngine>>,
    security: &Arc<Mutex<SecurityCore>>,
    task: &ScheduledTask,
) -> TaskExecOutcome {
    let decision = if let Ok(mut sec) = security.lock() {
        sec.authorize(&task.action_type, ActionSource::Scheduler, 15, false)
    } else {
        ActionDecision::Deny("Security Core lock error.".to_string())
    };

    match decision {
        ActionDecision::Deny(reason) => return TaskExecOutcome::Deferred(reason),
        ActionDecision::DryRun(msg) => return TaskExecOutcome::Simulated(msg),
        ActionDecision::Allow => {}
    }

    let (ok, msg) = match task.action_type.as_str() {
        "set_battery_mode" => {
            let raw = task.action_args["mode"].as_str().unwrap_or("");
            match security_core::validate_battery_mode(raw) {
                Ok(mode) => match engine.lock().map_err(|_| "Lock error".to_string()).and_then(|mut eng| {
                    eng.set_battery_mode(mode, true, 120, "scheduler")?;
                    Ok(eng.last_action.clone())
                }) {
                    Ok(m) => (true, m),
                    Err(e) => (false, e),
                },
                Err(e) => (false, e),
            }
        }
        "set_fan_mode" => {
            let raw = task.action_args["mode"].as_str().unwrap_or("");
            match security_core::validate_fan_mode(raw) {
                Ok(mode) => match engine.lock().map_err(|_| "Lock error".to_string()).and_then(|mut eng| {
                    eng.set_fan_mode(mode, true, 90, "scheduler")?;
                    Ok(eng.last_action.clone())
                }) {
                    Ok(m) => (true, m),
                    Err(e) => (false, e),
                },
                Err(e) => (false, e),
            }
        }
        "free_memory_safe" => match engine.lock() {
            Ok(mut eng) => {
                let res = eng.free_memory();
                (true, res.message)
            }
            Err(_) => (false, "State lock error".to_string()),
        },
        "notify" => {
            let msg = task.action_args["message"]
                .as_str()
                .unwrap_or("Pengingat otomatis Omni Assistant!")
                .to_string();
            (true, msg)
        }
        other => (
            false,
            format!("Aksi scheduler '{other}' tidak didukung."),
        ),
    };

    if let Ok(mut sec) = security.lock() {
        sec.record_outcome(&task.action_type, ActionSource::Scheduler, ok, &msg);
    }
    TaskExecOutcome::Executed(ok, msg)
}

/// Natural Indonesian conditional schedule parser for 0ms chat execution.
/// Examples:
/// - "kalau baterai 100% biarkan 1 jam lalu pindah ke balanced mode"
/// - "saat baterai 80% ubah ke lifespan"
/// - "ingatkan 30 menit lagi istirahat"
pub fn try_parse_natural_schedule_command(text: &str) -> Option<CreateScheduledTaskInput> {
    let low = text.to_ascii_lowercase();

    // 1. Reminder timer: "ingatkan 30 menit lagi ..." / "timer 15 menit ..."
    if (low.contains("ingatkan") || low.contains("reminder") || low.contains("timer"))
        && (low.contains("menit") || low.contains("jam"))
    {
        let delay = extract_delay_minutes(&low).unwrap_or(15);
        return Some(CreateScheduledTaskInput {
            title: Some(text.trim().to_string()),
            trigger_type: "timer".to_string(),
            threshold: None,
            delay_minutes: Some(delay),
            action_type: "notify".to_string(),
            action_args: Some(json!({ "message": text.trim() })),
            repeat: Some(false),
        });
    }

    // 2. Conditional battery rule: "kalau/saat/jika/bila baterai 100% ... balanced/lifespan/full"
    let has_cond = low.contains("kalau")
        || low.contains("kalo")
        || low.contains("saat")
        || low.contains("jika")
        || low.contains("bila")
        || low.contains("nanti")
        || low.contains("otomatis");
    if has_cond && (low.contains("baterai") || low.contains("batre") || low.contains("battery")) {
        let target_mode = if low.contains("balanced") || low.contains("80%") || low.contains("80 %") {
            Some("balanced")
        } else if low.contains("lifespan") || low.contains("60%") || low.contains("60 %") {
            Some("lifespan")
        } else if low.contains("full") && (low.contains("pindah ke full") || low.contains("ubah ke full")) {
            Some("full")
        } else {
            None
        };

        if let Some(mode) = target_mode {
            let threshold = extract_percent_before_action(&low).unwrap_or(100.0);
            let delay = extract_delay_minutes(&low).unwrap_or(0);
            let trigger_type = if threshold <= 35.0 || low.contains("turun") || low.contains("di bawah") {
                "battery_lte"
            } else {
                "battery_gte"
            };
            return Some(CreateScheduledTaskInput {
                title: None,
                trigger_type: trigger_type.to_string(),
                threshold: Some(threshold),
                delay_minutes: Some(delay),
                action_type: "set_battery_mode".to_string(),
                action_args: Some(json!({ "mode": mode })),
                repeat: Some(false),
            });
        }
    }

    None
}

fn extract_delay_minutes(low: &str) -> Option<u32> {
    let tokens: Vec<&str> = low.split_whitespace().collect();
    for i in 0..tokens.len() {
        if let Ok(num) = tokens[i].trim_matches(|c: char| !c.is_ascii_digit()).parse::<u32>() {
            if let Some(next) = tokens.get(i + 1) {
                if next.starts_with("jam") || next.starts_with("hour") {
                    return Some((num * 60).min(24 * 60));
                }
                if next.starts_with("menit") || next.starts_with("mnt") || next.starts_with("min") {
                    return Some(num.min(24 * 60));
                }
            }
        }
    }
    None
}

fn extract_percent_before_action(low: &str) -> Option<f64> {
    for tok in low.split_whitespace() {
        if let Some(stripped) = tok.strip_suffix('%') {
            if let Ok(v) = stripped.trim_matches(|c: char| !c.is_ascii_digit()).parse::<f64>() {
                if (10.0..=100.0).contains(&v) {
                    return Some(v);
                }
            }
        }
    }
    if low.contains("penuh") || low.contains("100") {
        return Some(100.0);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verify_natural_indonesian_scheduler_parser() {
        let parsed = try_parse_natural_schedule_command(
            "kalau baterai 100% biarkan 1 jam lalu pindah ke balanced mode",
        )
        .expect("should parse battery schedule");
        assert_eq!(parsed.trigger_type, "battery_gte");
        assert_eq!(parsed.threshold, Some(100.0));
        assert_eq!(parsed.delay_minutes, Some(60));
        assert_eq!(parsed.action_type, "set_battery_mode");
        assert_eq!(parsed.action_args.unwrap()["mode"], "balanced");

        let reminder = try_parse_natural_schedule_command("ingatkan 25 menit lagi istirahat mata")
            .expect("should parse reminder");
        assert_eq!(reminder.trigger_type, "timer");
        assert_eq!(reminder.delay_minutes, Some(25));
        assert_eq!(reminder.action_type, "notify");
    }

    #[test]
    fn verify_scheduler_respects_pause_dry_run_and_expiry() {
        use crate::security_core::SafetySettings;

        let engine = Arc::new(Mutex::new(OmniEngine::new()));

        // 1. Paused SecurityCore defers due timer task instead of executing
        let paused_sec = Arc::new(Mutex::new(SecurityCore::new_in_memory(SafetySettings {
            paused: true,
            ..SafetySettings::default()
        })));
        let mut sched = TaskScheduler { tasks: Vec::new() };
        let due_task = ScheduledTask {
            id: "t-pause".to_string(),
            title: "Notify test".to_string(),
            trigger_type: "timer".to_string(),
            threshold: None,
            delay_minutes: 1,
            action_type: "notify".to_string(),
            action_args: json!({"message": "hi"}),
            repeat: false,
            enabled: true,
            status: "waiting_delay".to_string(),
            waiting_reset: false,
            condition_met_at: Some((Utc::now() - ChronoDuration::minutes(2)).to_rfc3339()),
            execute_at: Some((Utc::now() - ChronoDuration::minutes(1)).to_rfc3339()),
            last_run_at: None,
            last_result: None,
            created_at: Utc::now().to_rfc3339(),
        };
        sched.tasks.push(due_task);
        let notices = sched.evaluate_tick(&engine, &paused_sec, None);
        assert!(notices.is_empty());
        assert_eq!(sched.tasks[0].status, "waiting_delay");
        assert!(sched.tasks[0].last_result.as_deref().unwrap_or("").contains("Pause"));

        // 2. Dry-Run simulates task without mutating hardware
        let dry_sec = Arc::new(Mutex::new(SecurityCore::new_in_memory(SafetySettings {
            dry_run: true,
            ..SafetySettings::default()
        })));
        let notices_dry = sched.evaluate_tick(&engine, &dry_sec, None);
        assert_eq!(notices_dry.len(), 1);
        assert!(notices_dry[0].message.contains("Dry-Run"));
        assert_eq!(sched.tasks[0].status, "completed");

        // 3. Stale waiting_delay (>12h overdue) expires cleanly to failed
        let ok_sec = Arc::new(Mutex::new(SecurityCore::new_in_memory(SafetySettings::default())));
        sched.tasks.clear();
        sched.tasks.push(ScheduledTask {
            id: "t-stale".to_string(),
            title: "Stale task".to_string(),
            trigger_type: "timer".to_string(),
            threshold: None,
            delay_minutes: 5,
            action_type: "notify".to_string(),
            action_args: json!({"message": "stale"}),
            repeat: false,
            enabled: true,
            status: "waiting_delay".to_string(),
            waiting_reset: false,
            condition_met_at: Some((Utc::now() - ChronoDuration::hours(15)).to_rfc3339()),
            execute_at: Some((Utc::now() - ChronoDuration::hours(14)).to_rfc3339()),
            last_run_at: None,
            last_result: None,
            created_at: Utc::now().to_rfc3339(),
        });
        let _ = sched.evaluate_tick(&engine, &ok_sec, None);
        assert_eq!(sched.tasks[0].status, "failed");
        assert!(!sched.tasks[0].enabled);
    }
}
