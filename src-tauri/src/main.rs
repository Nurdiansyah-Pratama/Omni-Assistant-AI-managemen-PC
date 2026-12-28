#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ai_router;
mod ai_settings;
mod asus_acpi;
mod asus_controls;
mod hardware;
mod hardware_intel;
mod hotkeys;
mod ipc_bridge;
mod laptop_care;
mod mcp_bridge;
mod media_dance;
mod scheduler;
mod security_core;
mod settings;
mod startup_and_tasks;
mod vision_capture;

use std::fs;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{LogicalPosition, LogicalSize, Manager, State};

use ai_router::{AiRuntimeContext, ChatRequestIn, ScreenAnalysisOut};
use ai_settings::{
    OllamaLocalStatus, ProviderTestResult, PublicVisionSettings, VisionSettingsInput,
};
use asus_acpi::{BatteryMode, FanMode};
use asus_controls::MyAsusPatch;
use hardware::{DisplayRefreshChangeResult, MemoryCleanupResult};
use laptop_care::{LaptopCareEngine, LaptopHealthReport};
use scheduler::{CreateScheduledTaskInput, DeleteTaskResult, ScheduledTask, TaskScheduler};
use security_core::{
    ActionAuditEntry, ActionDecision, ActionSource, SafetySettings, SafetySettingsPatch,
    SecurityCore,
};
use settings::{AutomationSettings, OmniEngine, SystemStatus, UserMemoryNote};
use startup_and_tasks::{
    ApprovalGate, InstalledAppEntry, PendingApproval, RequestApprovalInput, StartupAppStatus,
    TaskManagerSnapshot,
};

const COMPACT_W: f64 = 280.0;
const COMPACT_H: f64 = 220.0;
const EXPANDED_W: f64 = 430.0;
const EXPANDED_H: f64 = 640.0;
const SCREEN_MARGIN: f64 = 16.0;

struct AppState {
    engine: Arc<Mutex<OmniEngine>>,
    scheduler: Arc<Mutex<TaskScheduler>>,
    care: Arc<Mutex<LaptopCareEngine>>,
    approvals: Arc<Mutex<ApprovalGate>>,
    security: Arc<Mutex<SecurityCore>>,
    expanded: Mutex<bool>,
    always_on_top: Mutex<bool>,
    chat_abort: Arc<AtomicBool>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SyncResult {
    message: String,
    fan_mode: FanMode,
    battery_mode: BatteryMode,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RestoreResult {
    message: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnalyzeScreenInput {
    mode: Option<String>,
    user_prompt: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TestProviderResponse {
    settings: PublicVisionSettings,
    result: ProviderTestResult,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ToggleTaskInput {
    id: String,
    enabled: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MarkMaintenanceInput {
    item_id: String,
    note: Option<String>,
}

/* ============================================================================
 * Window & Hardware Commands (Fase 1)
 * ============================================================================ */

#[tauri::command]
fn set_expanded(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    expanded: bool,
) -> Result<(), String> {
    if let Ok(mut flag) = state.expanded.lock() {
        *flag = expanded;
    }
    let Some(win) = app.get_webview_window("main") else {
        return Ok(());
    };
    let (w, h) = if expanded {
        (EXPANDED_W, EXPANDED_H)
    } else {
        (COMPACT_W, COMPACT_H)
    };
    let _ = win.set_size(LogicalSize::new(w, h));
    position_bottom_right(&win, w, h);
    apply_pure_transparent_popup(&win);
    Ok(())
}

#[tauri::command]
fn close_window(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.hide();
    }
    Ok(())
}

#[tauri::command]
fn get_system_status(state: State<'_, AppState>) -> Result<SystemStatus, String> {
    let mut eng = state.engine.lock().map_err(|_| "State lock error")?;
    let mut status = eng.get_status();
    if let Ok(sched) = state.scheduler.lock() {
        if let Some(pending) = sched.pending_high_battery_target() {
            status.pending_battery_rule = serde_json::to_value(pending).ok();
        }
    }
    Ok(status)
}

#[tauri::command]
fn get_automation_settings(state: State<'_, AppState>) -> Result<AutomationSettings, String> {
    let eng = state.engine.lock().map_err(|_| "State lock error")?;
    Ok(eng.settings.clone())
}

#[tauri::command]
fn save_automation_settings(
    state: State<'_, AppState>,
    input: AutomationSettings,
) -> Result<AutomationSettings, String> {
    let mut eng = state.engine.lock().map_err(|_| "State lock error")?;
    Ok(eng.save_settings(input))
}

#[tauri::command]
fn free_up_memory(state: State<'_, AppState>) -> Result<MemoryCleanupResult, String> {
    let mut eng = state.engine.lock().map_err(|_| "State lock error")?;
    Ok(eng.free_memory())
}

#[tauri::command]
fn set_fan_mode(state: State<'_, AppState>, mode: String) -> Result<(), String> {
    let parsed = security_core::validate_fan_mode(&mode)?;
    if let Ok(mut sec) = state.security.lock() {
        if let ActionDecision::Deny(reason) = sec.authorize("set_fan_mode", ActionSource::UserPanel, 0, false) {
            return Err(reason);
        }
    }
    let mut eng = state.engine.lock().map_err(|_| "State lock error")?;
    let res = eng.set_fan_mode(parsed, true, 60, "panel");
    if let Ok(mut sec) = state.security.lock() {
        sec.record_outcome(
            "set_fan_mode",
            ActionSource::UserPanel,
            res.is_ok(),
            match &res {
                Ok(()) => eng.last_action.clone(),
                Err(e) => e.clone(),
            },
        );
    }
    res
}

#[tauri::command]
fn set_control_mode(
    state: State<'_, AppState>,
    mode: String,
    target: Option<String>,
) -> Result<String, String> {
    let valid = security_core::validate_control_mode(&mode)?;
    let scope = target.as_deref().unwrap_or("all");
    let mut eng = state.engine.lock().map_err(|_| "State lock error")?;
    let msg = eng.set_control_mode_target(scope, valid, "panel");
    let both_manual = eng.settings.fan_is_manual() && eng.settings.battery_is_manual();
    if let Ok(mut sec) = state.security.lock() {
        sec.update_settings(SafetySettingsPatch {
            manual_override: Some(both_manual),
            ..SafetySettingsPatch::default()
        });
        sec.record_outcome("set_control_mode", ActionSource::UserPanel, true, &msg);
    }
    Ok(msg)
}

#[tauri::command]
fn update_myasus_controls(
    state: State<'_, AppState>,
    patch: MyAsusPatch,
) -> Result<String, String> {
    let mut eng = state.engine.lock().map_err(|_| "State lock error")?;
    let msg = eng.update_myasus_controls(patch, "panel");
    if let Ok(mut sec) = state.security.lock() {
        sec.record_outcome("set_myasus_control", ActionSource::UserPanel, true, &msg);
    }
    Ok(msg)
}

#[tauri::command]
fn set_battery_mode(state: State<'_, AppState>, mode: String) -> Result<(), String> {
    let parsed = security_core::validate_battery_mode(&mode)?;
    if let Ok(mut sec) = state.security.lock() {
        if let ActionDecision::Deny(reason) = sec.authorize("set_battery_mode", ActionSource::UserPanel, 0, false) {
            return Err(reason);
        }
    }
    let mut eng = state.engine.lock().map_err(|_| "State lock error")?;
    let res = eng.set_battery_mode(parsed, true, 90, "panel");
    if let Ok(mut sec) = state.security.lock() {
        sec.record_outcome(
            "set_battery_mode",
            ActionSource::UserPanel,
            res.is_ok(),
            match &res {
                Ok(()) => eng.last_action.clone(),
                Err(e) => e.clone(),
            },
        );
    }
    res
}

#[tauri::command]
fn set_battery_limit(state: State<'_, AppState>, limit: u32) -> Result<String, String> {
    let valid_limit = security_core::validate_battery_limit(limit)?;
    let mut eng = state.engine.lock().map_err(|_| "State lock error")?;
    let res = eng.set_battery_limit(valid_limit, "panel");
    if let Ok(mut sec) = state.security.lock() {
        sec.record_outcome(
            "set_battery_limit",
            ActionSource::UserPanel,
            res.is_ok(),
            res.as_ref().map_or_else(|e| e.clone(), |m| m.clone()),
        );
    }
    res
}

#[tauri::command]
fn set_auto_refresh_rate(state: State<'_, AppState>, enabled: bool) -> Result<String, String> {
    let mut eng = state.engine.lock().map_err(|_| "State lock error")?;
    Ok(eng.set_auto_refresh_rate(enabled, "panel"))
}

#[tauri::command]
fn run_pc_boost(state: State<'_, AppState>) -> Result<hardware::PcBoostResult, String> {
    let mut eng = state.engine.lock().map_err(|_| "State lock error")?;
    Ok(eng.run_pc_boost("omni"))
}

#[tauri::command]
fn open_pc_manager() -> Result<String, String> {
    hardware::open_pc_manager_native()
}

#[tauri::command]
fn open_custom_tool(tool_id: String) -> Result<String, String> {
    hardware::open_custom_tool_native(&tool_id)
}

#[tauri::command]
fn get_media_dance_state() -> media_dance::MediaDanceState {
    media_dance::global().get_state()
}

#[tauri::command]
fn set_music_dance_enabled(enabled: bool) -> media_dance::MediaDanceState {
    media_dance::global().set_enabled(enabled)
}

#[tauri::command]
fn mcp_list_tools(server: String) -> Result<String, String> {
    mcp_bridge::list_mcp_tools(&server)
}

#[tauri::command]
fn mcp_call_tool(server: String, tool_name: String, arguments: serde_json::Value) -> Result<String, String> {
    mcp_bridge::call_mcp_tool(&server, &tool_name, arguments)
}

#[tauri::command]
fn restore_auto_control(
    state: State<'_, AppState>,
    target: Option<String>,
) -> Result<RestoreResult, String> {
    let mut eng = state.engine.lock().map_err(|_| "State lock error")?;
    let message = eng.restore_auto(target.as_deref().unwrap_or("all"));
    Ok(RestoreResult { message })
}

#[tauri::command]
fn set_display_refresh_rate(
    state: State<'_, AppState>,
    hz: u32,
) -> Result<DisplayRefreshChangeResult, String> {
    let mut eng = state.engine.lock().map_err(|_| "State lock error")?;
    eng.set_display_refresh(hz, true, 60)
}

#[tauri::command]
fn sync_ghelper(state: State<'_, AppState>) -> Result<SyncResult, String> {
    let mut eng = state.engine.lock().map_err(|_| "State lock error")?;
    let (message, fan_mode, battery_mode) = eng.sync_now_with_ghelper();
    Ok(SyncResult {
        message,
        fan_mode,
        battery_mode,
    })
}

#[tauri::command]
fn set_awake_mode(state: State<'_, AppState>, enabled: bool) -> Result<bool, String> {
    let mut eng = state.engine.lock().map_err(|_| "State lock error")?;
    Ok(eng.set_awake(enabled))
}

#[tauri::command]
fn open_myasus() -> Result<(), String> {
    asus_acpi::open_shell_target(r"shell:AppsFolder\B9ECED6F.ASUSPCAssistant_qmba6cd70vzyy!App")
}

#[tauri::command]
fn open_ghelper() -> Result<String, String> {
    let exe = asus_acpi::find_ghelper_exe().ok_or_else(|| {
        "G-Helper belum ditemukan di %LOCALAPPDATA%\\Programs\\GHelper\\GHelper.exe.".to_string()
    })?;
    asus_acpi::launch_exe_detached(&exe)?;
    Ok("G-Helper dibuka / difokuskan.".to_string())
}

#[tauri::command]
fn open_ai_studio_camera() -> Result<String, String> {
    let exe = asus_acpi::find_ai_studio_camera_exe()
        .ok_or_else(|| "AI_Studio_Camera.exe belum ditemukan.".to_string())?;
    asus_acpi::launch_exe_detached(&exe)?;
    Ok("AI Studio Camera dibuka.".to_string())
}

#[tauri::command]
fn open_task_manager() -> Result<String, String> {
    asus_acpi::open_shell_target("taskmgr.exe")?;
    Ok("Windows Task Manager dibuka.".to_string())
}

#[tauri::command]
fn read_clipboard() -> String {
    vision_capture::read_clipboard_text()
}

#[tauri::command]
fn get_memory_notes() -> Vec<UserMemoryNote> {
    let path = settings::user_data_dir().join("notes.json");
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

#[tauri::command]
fn add_memory_note(note: String) -> serde_json::Value {
    let clean = note.trim().to_string();
    if clean.is_empty() {
        return serde_json::json!({ "ok": false, "reason": "Catatan kosong." });
    }
    let mut notes = get_memory_notes();
    notes.push(UserMemoryNote {
        id: format!("note-{}", chrono::Utc::now().timestamp_millis()),
        note: clean.clone(),
        created_at: chrono::Utc::now().to_rfc3339(),
    });
    let path = settings::user_data_dir().join("notes.json");
    let _ = fs::write(path, serde_json::to_string_pretty(&notes).unwrap_or_default());
    serde_json::json!({ "ok": true, "note": clean })
}

#[tauri::command]
fn remove_memory_note(id: String) -> Vec<UserMemoryNote> {
    let mut notes = get_memory_notes();
    notes.retain(|n| n.id != id);
    let path = settings::user_data_dir().join("notes.json");
    let _ = fs::write(path, serde_json::to_string_pretty(&notes).unwrap_or_default());
    notes
}

/* ============================================================================
 * 7-Provider AI Router, DPAPI Settings, Vision & Ollama Commands (Fase 2)
 * ============================================================================ */

#[tauri::command]
fn get_vision_settings() -> PublicVisionSettings {
    ai_settings::get_public_vision_settings()
}

#[tauri::command]
fn save_vision_settings(input: VisionSettingsInput) -> Result<PublicVisionSettings, String> {
    ai_settings::save_vision_settings(input)
}

#[tauri::command]
fn remove_provider_api_key(provider: String) -> PublicVisionSettings {
    ai_settings::remove_provider_api_key(&provider)
}

#[tauri::command]
async fn test_provider(provider: String) -> Result<TestProviderResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (settings, result) = ai_router::test_ai_provider(&provider);
        TestProviderResponse { settings, result }
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))
}

#[tauri::command]
async fn chat_ai(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ChatRequestIn,
) -> Result<serde_json::Value, String> {
    let ctx = AiRuntimeContext {
        engine: Arc::clone(&state.engine),
        scheduler: Arc::clone(&state.scheduler),
        care: Arc::clone(&state.care),
        security: Arc::clone(&state.security),
    };
    let abort = Arc::clone(&state.chat_abort);
    tauri::async_runtime::spawn_blocking(move || {
        ai_router::handle_ai_chat(Some(app), &ctx, &abort, input)
    })
    .await
    .map_err(|e| format!("Chat task error: {e}"))
}

#[tauri::command]
fn abort_chat(state: State<'_, AppState>) {
    state.chat_abort.store(true, Ordering::Relaxed);
}

#[tauri::command]
async fn analyze_screen(input: Option<AnalyzeScreenInput>) -> Result<ScreenAnalysisOut, String> {
    let mode = input
        .as_ref()
        .and_then(|i| i.mode.clone())
        .unwrap_or_else(|| "general".to_string());
    let prompt = input.and_then(|i| i.user_prompt);
    tauri::async_runtime::spawn_blocking(move || {
        let resolved = ai_settings::load_resolved_settings();
        ai_router::analyze_screen_with_settings(&resolved, &mode, prompt.as_deref())
    })
    .await
    .map_err(|e| format!("Vision task error: {e}"))?
}

#[tauri::command]
async fn detect_ollama(base_url: Option<String>) -> Result<OllamaLocalStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        ai_settings::detect_ollama_status(base_url.as_deref())
    })
    .await
    .map_err(|e| format!("Ollama detect error: {e}"))
}

#[tauri::command]
async fn start_ollama(base_url: Option<String>) -> Result<OllamaLocalStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        ai_settings::start_ollama_service(base_url.as_deref())
    })
    .await
    .map_err(|e| format!("Ollama start error: {e}"))
}

/* ============================================================================
 * Fase 3: Smart Scheduler, Laptop Care, Startup Manager, Task Manager & Approvals
 * ============================================================================ */

#[tauri::command]
fn list_scheduled_tasks(state: State<'_, AppState>) -> Result<Vec<ScheduledTask>, String> {
    let sched = state.scheduler.lock().map_err(|_| "Scheduler lock error")?;
    Ok(sched.list())
}

#[tauri::command]
fn create_scheduled_task(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: CreateScheduledTaskInput,
) -> Result<ScheduledTask, String> {
    let created = {
        let mut sched = state.scheduler.lock().map_err(|_| "Scheduler lock error")?;
        let task = sched.create(input);
        let _ = sched.evaluate_tick(&state.engine, &state.security, Some(&app));
        task
    };
    Ok(created)
}

#[tauri::command]
fn toggle_scheduled_task(
    state: State<'_, AppState>,
    input: ToggleTaskInput,
) -> Result<Option<ScheduledTask>, String> {
    let mut sched = state.scheduler.lock().map_err(|_| "Scheduler lock error")?;
    Ok(sched.toggle(&input.id, input.enabled))
}

#[tauri::command]
fn delete_scheduled_task(
    state: State<'_, AppState>,
    id: String,
) -> Result<DeleteTaskResult, String> {
    let mut sched = state.scheduler.lock().map_err(|_| "Scheduler lock error")?;
    Ok(sched.delete(&id))
}

#[tauri::command]
async fn get_laptop_health_report(
    state: State<'_, AppState>,
    force: Option<bool>,
) -> Result<LaptopHealthReport, String> {
    let engine = Arc::clone(&state.engine);
    let care = Arc::clone(&state.care);
    let do_force = force.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        let vols = engine
            .lock()
            .map(|mut e| e.sampler.sample_volumes())
            .unwrap_or_default();
        let temp = asus_acpi::read_acpi_cpu_temp_c().map(|t| t as f64);
        let mut c = care.lock().map_err(|_| "Care lock error".to_string())?;
        Ok(c.build_report(vols, temp, do_force))
    })
    .await
    .map_err(|e| format!("Health report task error: {e}"))?
}

#[tauri::command]
async fn mark_maintenance_done(
    state: State<'_, AppState>,
    input: MarkMaintenanceInput,
) -> Result<LaptopHealthReport, String> {
    let engine = Arc::clone(&state.engine);
    let care = Arc::clone(&state.care);
    tauri::async_runtime::spawn_blocking(move || {
        let vols = engine
            .lock()
            .map(|mut e| e.sampler.sample_volumes())
            .unwrap_or_default();
        let temp = asus_acpi::read_acpi_cpu_temp_c().map(|t| t as f64);
        let mut c = care.lock().map_err(|_| "Care lock error".to_string())?;
        c.mark_maintenance_done(&input.item_id, input.note);
        Ok(c.build_report(vols, temp, false))
    })
    .await
    .map_err(|e| format!("Maintenance task error: {e}"))?
}

#[tauri::command]
fn get_startup_status() -> StartupAppStatus {
    startup_and_tasks::get_startup_status()
}

#[tauri::command]
fn set_startup_enabled(enabled: bool) -> Result<StartupAppStatus, String> {
    startup_and_tasks::set_startup_enabled(enabled)
}

#[tauri::command]
fn open_startup_settings() -> Result<(), String> {
    startup_and_tasks::open_startup_settings()
}

#[tauri::command]
async fn get_task_manager_snapshot() -> Result<TaskManagerSnapshot, String> {
    tauri::async_runtime::spawn_blocking(startup_and_tasks::get_task_manager_snapshot)
        .await
        .map_err(|e| format!("Task Manager snapshot error: {e}"))
}

#[tauri::command]
async fn list_installed_apps(query: Option<String>) -> Result<Vec<InstalledAppEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        startup_and_tasks::list_installed_apps_native(query.as_deref())
    })
    .await
    .map_err(|e| format!("Installed apps scan error: {e}"))
}

#[tauri::command]
fn list_pending_approvals(state: State<'_, AppState>) -> Result<Vec<PendingApproval>, String> {
    let gate = state.approvals.lock().map_err(|_| "Approval lock error")?;
    Ok(gate.list())
}

#[tauri::command]
fn request_approval(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: RequestApprovalInput,
) -> Result<PendingApproval, String> {
    let mut gate = state.approvals.lock().map_err(|_| "Approval lock error")?;
    Ok(gate.request(input, Some(&app)))
}

#[tauri::command]
fn approve_action(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<Option<PendingApproval>, String> {
    let mut gate = state.approvals.lock().map_err(|_| "Approval lock error")?;
    Ok(gate.approve(&id, Some(&app)))
}

#[tauri::command]
fn reject_action(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<Option<PendingApproval>, String> {
    let mut gate = state.approvals.lock().map_err(|_| "Approval lock error")?;
    Ok(gate.reject(&id, Some(&app)))
}

#[tauri::command]
fn get_safety_settings(state: State<'_, AppState>) -> Result<SafetySettings, String> {
    let sec = state.security.lock().map_err(|_| "Security lock error")?;
    Ok(sec.get_settings())
}

#[tauri::command]
fn update_safety_settings(
    state: State<'_, AppState>,
    input: SafetySettingsPatch,
) -> Result<SafetySettings, String> {
    if let Some(paused) = input.paused {
        if let Ok(mut eng) = state.engine.lock() {
            let mut next = eng.settings.clone();
            next.enabled = !paused;
            eng.save_settings(next);
        }
    }
    if let Some(manual) = input.manual_override {
        if let Ok(mut eng) = state.engine.lock() {
            eng.set_control_mode(if manual { "manual" } else { "auto" }, "panel");
        }
    }
    let mut sec = state.security.lock().map_err(|_| "Security lock error")?;
    Ok(sec.update_settings(input))
}

#[tauri::command]
fn get_action_logs(state: State<'_, AppState>) -> Result<Vec<ActionAuditEntry>, String> {
    let sec = state.security.lock().map_err(|_| "Security lock error")?;
    Ok(sec.get_logs())
}

#[tauri::command]
fn get_dashboard_preferences() -> serde_json::Value {
    let path = settings::user_data_dir().join("dashboard-prefs.json");
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .filter(|v: &serde_json::Value| v.is_object())
        .unwrap_or_else(|| serde_json::json!({}))
}

#[tauri::command]
fn update_dashboard_preference(key: String, value: serde_json::Value) -> Result<serde_json::Value, String> {
    let clean_key = key.trim();
    if clean_key.is_empty() || clean_key.len() > 80 {
        return Err("Key preferensi tidak valid.".to_string());
    }
    let mut prefs = get_dashboard_preferences();
    if let Some(obj) = prefs.as_object_mut() {
        obj.insert(clean_key.to_string(), value);
    }
    let path = settings::user_data_dir().join("dashboard-prefs.json");
    let json = serde_json::to_string_pretty(&prefs).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| format!("Gagal menyimpan preferensi: {e}"))?;
    Ok(prefs)
}

#[tauri::command]
fn forget_dashboard_memory() -> Result<serde_json::Value, String> {
    let dir = settings::user_data_dir();
    let _ = fs::write(dir.join("notes.json"), "[]");
    let _ = fs::write(dir.join("dashboard-prefs.json"), "{}");
    Ok(serde_json::json!({ "ok": true, "cleared": true }))
}

#[tauri::command]
fn export_dashboard_memory() -> Result<String, String> {
    let dir = settings::user_data_dir();
    let notes = get_memory_notes();
    let prefs = get_dashboard_preferences();
    let payload = serde_json::json!({
        "exportedAt": chrono::Utc::now().to_rfc3339(),
        "runtime": "omni-assistant-rust",
        "preferences": prefs,
        "notes": notes,
    });
    let file_name = format!(
        "omni-memory-export-{}.json",
        chrono::Utc::now().format("%Y%m%d-%H%M%S")
    );
    let out_path = dir.join(file_name);
    let json = serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?;
    fs::write(&out_path, json).map_err(|e| format!("Gagal mengekspor memori: {e}"))?;
    Ok(out_path.to_string_lossy().to_string())
}

fn position_bottom_right(win: &tauri::WebviewWindow, width: f64, height: f64) {
    if let Ok(Some(monitor)) = win.primary_monitor() {
        let scale = monitor.scale_factor();
        let size = monitor.size();
        let logical_w = size.width as f64 / scale;
        let logical_h = size.height as f64 / scale;
        let x = (logical_w - width - SCREEN_MARGIN).max(0.0);
        let y = (logical_h - height - SCREEN_MARGIN - 44.0).max(0.0);
        let _ = win.set_position(LogicalPosition::new(x, y));
    }
}

/// Subclass Win32 WndProc to completely block `WM_NCPAINT`, `WM_NCACTIVATE` classic titlebar painting,
/// `WM_NCCALCSIZE` frame reservation, and `WM_ERASEBKGND` opaque fills, while stripping `WS_CAPTION`
/// and disabling DWM border/backdrop/AccentBlurBehind (so Windhawk `translucent-windows` & Win32
/// focus changes NEVER draw any box, border, or classic blue titlebar strip!).
#[cfg(windows)]
static ORIG_WNDPROC: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(0);

#[cfg(windows)]
unsafe extern "system" fn frameless_transparent_wndproc(
    hwnd: windows::Win32::Foundation::HWND,
    msg: u32,
    wparam: windows::Win32::Foundation::WPARAM,
    lparam: windows::Win32::Foundation::LPARAM,
) -> windows::Win32::Foundation::LRESULT {
    use windows::Win32::Foundation::LRESULT;
    use windows::Win32::UI::WindowsAndMessaging::{
        CallWindowProcW, WM_ERASEBKGND, WM_NCACTIVATE, WM_NCCALCSIZE, WM_NCPAINT, WNDPROC,
    };

    match msg {
        WM_NCCALCSIZE if wparam.0 != 0 => return LRESULT(0),
        WM_NCPAINT => return LRESULT(0),
        WM_NCACTIVATE => return LRESULT(1),
        WM_ERASEBKGND => return LRESULT(1),
        _ => {}
    }

    let orig = ORIG_WNDPROC.load(Ordering::Relaxed);
    if orig != 0 {
        let proc_fn: WNDPROC = Some(std::mem::transmute(orig));
        CallWindowProcW(proc_fn, hwnd, msg, wparam, lparam)
    } else {
        windows::Win32::UI::WindowsAndMessaging::DefWindowProcW(hwnd, msg, wparam, lparam)
    }
}

fn apply_pure_transparent_popup(win: &tauri::WebviewWindow) {
    #[cfg(windows)]
    {
        use std::ffi::c_void;
        use windows::core::PCSTR;
        use windows::Win32::Foundation::HWND;
        use windows::Win32::Graphics::Dwm::{
            DwmExtendFrameIntoClientArea, DwmSetWindowAttribute, DWMWINDOWATTRIBUTE,
            DWMWA_BORDER_COLOR, DWMWA_SYSTEMBACKDROP_TYPE, DWMWA_WINDOW_CORNER_PREFERENCE,
        };
        use windows::Win32::System::LibraryLoader::{GetModuleHandleA, GetProcAddress};
        use windows::Win32::UI::Controls::MARGINS;
        use windows::Win32::UI::WindowsAndMessaging::{
            GetWindowLongW, SetWindowLongPtrW, SetWindowLongW, SetWindowPos, GWLP_WNDPROC,
            GWL_STYLE, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
        };

        let Ok(raw) = win.hwnd() else {
            return;
        };
        let hwnd = HWND(raw.0);

        unsafe {
            // Install WndProc subclass once to permanently swallow WM_NCACTIVATE/WM_NCPAINT/WM_NCCALCSIZE
            if ORIG_WNDPROC.load(Ordering::Relaxed) == 0 {
                let prev = SetWindowLongPtrW(
                    hwnd,
                    GWLP_WNDPROC,
                    frameless_transparent_wndproc as *const () as isize,
                );
                if prev != 0 {
                    ORIG_WNDPROC.store(prev, Ordering::Relaxed);
                }
            }

            let cur = GetWindowLongW(hwnd, GWL_STYLE) as u32;
            // Remove WS_CAPTION(0x00C00000), WS_THICKFRAME(0x00040000), WS_SYSMENU(0x00080000),
            // WS_MINIMIZEBOX(0x00020000), WS_MAXIMIZEBOX(0x00010000), add WS_POPUP(0x80000000)
            let next = (cur & !0x00CF_0000) | 0x8000_0000;
            if next != cur {
                SetWindowLongW(hwnd, GWL_STYLE, next as i32);
            }

            // Extend DWM alpha glass across entire client area (-1 margins)
            let margins = MARGINS {
                cxLeftWidth: -1,
                cxRightWidth: -1,
                cyTopHeight: -1,
                cyBottomHeight: -1,
            };
            let _ = DwmExtendFrameIntoClientArea(hwnd, &margins);

            let no_round: u32 = 1; // DWMWCP_DONOTROUND
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &no_round as *const u32 as *const c_void,
                std::mem::size_of::<u32>() as u32,
            );
            let no_border: u32 = 0xFFFF_FFFE; // DWMWA_COLOR_NONE
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_BORDER_COLOR,
                &no_border as *const u32 as *const c_void,
                std::mem::size_of::<u32>() as u32,
            );
            let no_backdrop: u32 = 1; // DWMSBT_NONE
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_SYSTEMBACKDROP_TYPE,
                &no_backdrop as *const u32 as *const c_void,
                std::mem::size_of::<u32>() as u32,
            );
            let zero: u32 = 0;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWINDOWATTRIBUTE(20),
                &zero as *const u32 as *const c_void,
                std::mem::size_of::<u32>() as u32,
            );

            // Clear AccentBlurBehind (WCA_ACCENT_POLICY = 19 -> ACCENT_DISABLED = 0)
            #[repr(C)]
            struct AccentPolicy {
                accent_state: i32,
                accent_flags: i32,
                gradient_color: u32,
                animation_id: i32,
            }
            #[repr(C)]
            struct WindowCompositionAttribData {
                attrib: i32,
                pv_data: *mut c_void,
                cb_data: usize,
            }
            type SetWcaFn = unsafe extern "system" fn(HWND, *mut WindowCompositionAttribData) -> i32;

            if let Ok(hmod) = GetModuleHandleA(PCSTR(b"user32.dll\0".as_ptr())) {
                if let Some(proc_ptr) = GetProcAddress(hmod, PCSTR(b"SetWindowCompositionAttribute\0".as_ptr())) {
                    let set_wca: SetWcaFn = std::mem::transmute(proc_ptr);
                    let mut policy = AccentPolicy {
                        accent_state: 0,
                        accent_flags: 0,
                        gradient_color: 0,
                        animation_id: 0,
                    };
                    let mut data = WindowCompositionAttribData {
                        attrib: 19,
                        pv_data: &mut policy as *mut AccentPolicy as *mut c_void,
                        cb_data: std::mem::size_of::<AccentPolicy>(),
                    };
                    let _ = set_wca(hwnd, &mut data);
                }
            }

            let _ = SetWindowPos(
                hwnd,
                None,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
    }
}

/* ============================================================================
 * Comprehensive Self-Test CLI (`--selftest`) covering Fase 1 + Fase 2 + Fase 3
 * ============================================================================ */

fn run_selftest_cli() {
    println!("=== Omni Assistant Rust Core v1.0.0 (Fase 1 + 2 + 3) Self-Test ===");
    let mut eng = OmniEngine::new();
    let st = eng.get_status();
    println!("ATKACPI (\\\\.\\ATKACPI) Available : {}", asus_acpi::acpi_is_available());
    println!("Fan / Battery (ATKACPI)         : {:?} / {:?}", st.fan_mode, st.battery_mode);
    println!("Display OLED                    : {}x{} @ {} Hz ({:?})", st.display.width, st.display.height, st.display.current_hz, st.display.supported_hz);
    println!("G-Helper / AI Studio Camera     : gh_running={} cam_installed={}", st.ghelper.running, st.ai_studio_camera.installed);

    // Fase 2 checks:
    let cap = vision_capture::capture_primary_screen_jpeg_b64().expect("Win32 GDI capture failed");
    println!(
        "Win32 GDI Vision Capture        : {}x{} -> JPEG Base64 ({} chars)",
        cap.width,
        cap.height,
        cap.jpeg_base64.len()
    );

    #[cfg(windows)]
    {
        let sample = b"omni-dpapi-roundtrip-check";
        let enc = hardware::dpapi_protect(sample).expect("DPAPI protect failed");
        let dec = hardware::dpapi_unprotect(&enc).expect("DPAPI unprotect failed");
        assert_eq!(sample.as_slice(), dec.as_slice());
        println!("Windows DPAPI Round-Trip        : OK ({} bytes encrypted)", enc.len());
    }

    let ollama = ai_settings::detect_ollama_status(None);
    println!(
        "Local Ollama Auto-Detect        : installed={} running={} models={:?}",
        ollama.installed, ollama.running, ollama.models
    );

    // Fase 3 checks:
    let vols = eng.sampler.sample_volumes();
    let engine_arc = Arc::new(Mutex::new(eng));
    let scheduler_arc = Arc::new(Mutex::new(TaskScheduler::new()));
    let care_arc = Arc::new(Mutex::new(LaptopCareEngine::new()));
    let security_arc = Arc::new(Mutex::new(SecurityCore::new()));
    let ctx = AiRuntimeContext {
        engine: Arc::clone(&engine_arc),
        scheduler: Arc::clone(&scheduler_arc),
        care: Arc::clone(&care_arc),
        security: Arc::clone(&security_arc),
    };
    let abort = Arc::new(AtomicBool::new(false));

    // Direct 0ms Rust chat command check
    let chat_res = ai_router::handle_ai_chat(
        None,
        &ctx,
        &abort,
        ChatRequestIn {
            request_id: Some("selftest-1".to_string()),
            messages: vec![ai_router::ChatMessageIn {
                role: "user".to_string(),
                content: "sinkron g-helper".to_string(),
            }],
            mode: Some("general".to_string()),
            focus: None,
        },
    );
    println!("Direct Chat Command ('sinkron') : ok={} msg={}", chat_res["ok"], chat_res["message"]);

    // Fase 3 Scheduler create + list + cleanup check
    {
        let mut sched = scheduler_arc.lock().unwrap();
        let created = sched.create(CreateScheduledTaskInput {
            title: Some("[Selftest] Timer Demo".to_string()),
            trigger_type: "timer".to_string(),
            threshold: None,
            delay_minutes: Some(30),
            action_type: "notify".to_string(),
            action_args: Some(serde_json::json!({"message": "Test"})),
            repeat: Some(false),
        });
        let total = sched.list().len();
        let del = sched.delete(&created.id);
        println!(
            "Smart Scheduler (create/delete) : id={} total_before={} removed={}",
            created.id, total, del.removed
        );
    }

    // Fase 3 Laptop Care Health Report (real Battery + SSD + Guides)
    {
        let mut care = care_arc.lock().unwrap();
        let rep = care.build_report(vols, st.temperature_celsius.map(|t| t as f64), true);
        println!(
            "Laptop Care Health Report       : score={}/100 ({}) batHealth={:?}% drives={} vols={} guides={}",
            rep.overall_score,
            rep.grade,
            rep.battery_health.health_percent,
            rep.drives.len(),
            rep.volumes.len(),
            rep.guides.len()
        );
    }

    // Fase 3 Native Startup Manager + Task Manager + Installed Apps + Approval Gate
    let startup = startup_and_tasks::get_startup_status();
    println!(
        "Native Startup Manager          : enabled={} mode={} admin={}",
        startup.enabled, startup.mode, startup.is_admin
    );
    let tm = startup_and_tasks::get_task_manager_snapshot();
    let apps = startup_and_tasks::list_installed_apps_native(None);
    println!(
        "Native Task Manager & Apps      : procs={} startupApps={} temp={:.1}MB ({} files) installedApps={}",
        tm.top_processes.len(),
        tm.startup_apps.len(),
        tm.temp_junk_mb,
        tm.temp_junk_files,
        apps.len()
    );
    let mut gate = ApprovalGate::new();
    let req = gate.request(
        RequestApprovalInput {
            action_type: "clean_temp_files".to_string(),
            title: "Test Approval".to_string(),
            target: "%TEMP%".to_string(),
            reason: "Selftest".to_string(),
            risk: Some("low".to_string()),
            via_pc_manager: None,
            payload: None,
        },
        None,
    );
    let rej = gate.reject(&req.id, None).unwrap();
    println!("Safe Approval Gate              : id={} status={}", rej.id, rej.status);

    println!("SELFTEST FASE 1+2+3 ALL OK!");
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--selftest") {
        run_selftest_cli();
        return;
    }

    // Prevent duplicate GUI instances
    if !hotkeys::acquire_single_instance_guard() {
        return;
    }

    let start_hidden = args.iter().any(|a| a == "--startup");

    let engine = Arc::new(Mutex::new(OmniEngine::new()));
    let scheduler = Arc::new(Mutex::new(TaskScheduler::new()));
    let care = Arc::new(Mutex::new(LaptopCareEngine::new()));
    let approvals = Arc::new(Mutex::new(ApprovalGate::new()));
    let security = Arc::new(Mutex::new(SecurityCore::new()));

    let bg_engine = Arc::clone(&engine);
    let bg_scheduler = Arc::clone(&scheduler);
    let bg_care = Arc::clone(&care);
    let bg_security = Arc::clone(&security);
    let ipc_security = Arc::clone(&security);
    let chat_abort = Arc::new(AtomicBool::new(false));
    let ipc_abort = Arc::clone(&chat_abort);

    tauri::Builder::default()
        .manage(AppState {
            engine,
            scheduler,
            care,
            approvals,
            security,
            expanded: Mutex::new(false),
            always_on_top: Mutex::new(true),
            chat_abort,
        })
        .setup(move |app| {
            if let Some(win) = app.get_webview_window("main") {
                position_bottom_right(&win, COMPACT_W, COMPACT_H);
                apply_pure_transparent_popup(&win);
                if start_hidden {
                    let _ = win.hide();
                } else {
                    // Re-apply shortly after creation so async DWM hooks (e.g. Windhawk) never re-add blur/border
                    let win_clone = win.clone();
                    std::thread::spawn(move || {
                        for delay_ms in [250u64, 900u64] {
                            std::thread::sleep(Duration::from_millis(delay_ms));
                            let w_inner = win_clone.clone();
                            let _ = win_clone.run_on_main_thread(move || {
                                apply_pure_transparent_popup(&w_inner);
                            });
                        }
                    });
                }
            }

            // Start native Win32 Global Hotkeys (Ctrl+Shift+Space, Ctrl+Shift+S, Ctrl+Shift+V)
            hotkeys::start_global_hotkeys(app.handle().clone());

            // Start ultra-lightweight native Windows Music Dance detector (SMTC + WASAPI peak)
            media_dance::global().start_monitor(app.handle().clone());

            // Start zero-dependency local 2-way live sync IPC bridge (127.0.0.1:38421 <-> G-Helper 38422 + PhoneBox Voice)
            ipc_bridge::start_ipc_server(
                AiRuntimeContext {
                    engine: Arc::clone(&bg_engine),
                    scheduler: Arc::clone(&bg_scheduler),
                    care: Arc::clone(&bg_care),
                    security: Arc::clone(&ipc_security),
                },
                Arc::clone(&ipc_abort),
                app.handle().clone(),
            );

            let chat_item = MenuItem::with_id(app, "chat", "Buka / Tutup Chat (Ctrl+Shift+Space)", true, None::<&str>)?;
            let vision_item = MenuItem::with_id(app, "vision", "Analisis Layar (Ctrl+Shift+S)", true, None::<&str>)?;
            let clip_item = MenuItem::with_id(app, "clip", "Tanya Clipboard (Ctrl+Shift+V)", true, None::<&str>)?;
            let sep1 = PredefinedMenuItem::separator(app)?;
            let toggle_item = MenuItem::with_id(app, "toggle", "Tampilkan / Sembunyikan Omni", true, None::<&str>)?;
            let top_item = MenuItem::with_id(app, "toggle_top", "Toggle Selalu di Atas (Always on Top)", true, None::<&str>)?;
            let trim_item = MenuItem::with_id(app, "boost_pc", "⚡ Boost PC (RAM + Temp · Sinkron)", true, None::<&str>)?;
            let pcm_item = MenuItem::with_id(app, "open_pcm", "Buka Microsoft PC Manager", true, None::<&str>)?;
            let sync_item = MenuItem::with_id(app, "sync_gh", "Sinkron 3 Arah (G-Helper + MyASUS)", true, None::<&str>)?;
            let awake_item = MenuItem::with_id(app, "toggle_awake", "Toggle Mode Awake (Cegah Sleep)", true, None::<&str>)?;
            let cam_item = MenuItem::with_id(app, "open_cam", "Buka AI Studio Camera", true, None::<&str>)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "quit", "Keluar Omni Assistant", true, None::<&str>)?;

            let menu = Menu::with_items(
                app,
                &[
                    &chat_item,
                    &vision_item,
                    &clip_item,
                    &sep1,
                    &toggle_item,
                    &top_item,
                    &trim_item,
                    &pcm_item,
                    &sync_item,
                    &awake_item,
                    &cam_item,
                    &sep2,
                    &quit_item,
                ],
            )?;

            let tray_engine = Arc::clone(&bg_engine);
            let tray_care = Arc::clone(&bg_care);
            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("Omni Assistant v1.0.0 (Native Rust + Tauri v2)")
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "chat" => hotkeys::emit_quick_action(app, "toggle-chat", None),
                    "vision" => hotkeys::emit_quick_action(app, "analyze-screen", None),
                    "clip" => {
                        let clip = vision_capture::read_clipboard_text();
                        hotkeys::emit_quick_action(app, "clipboard-ask", Some(clip));
                    }
                    "toggle" => {
                        if let Some(w) = app.get_webview_window("main") {
                            if w.is_visible().unwrap_or(false) {
                                let _ = w.hide();
                            } else {
                                let _ = w.show();
                                let _ = w.set_focus();
                            }
                        }
                    }
                    "toggle_top" => {
                        let state = app.state::<AppState>();
                        let next = if let Ok(mut flag) = state.always_on_top.lock() {
                            *flag = !*flag;
                            *flag
                        } else {
                            true
                        };
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.set_always_on_top(next);
                        }
                    }
                    "boost_pc" => {
                        if let Ok(mut eng) = tray_engine.lock() {
                            let _ = eng.run_pc_boost("omni");
                        }
                    }
                    "open_pcm" => {
                        let _ = open_pc_manager();
                    }
                    "sync_gh" => {
                        if let Ok(mut eng) = tray_engine.lock() {
                            let _ = eng.sync_now_with_ghelper();
                        }
                    }
                    "toggle_awake" => {
                        if let Ok(mut eng) = tray_engine.lock() {
                            let next = !eng.awake_enabled;
                            eng.set_awake(next);
                        }
                    }
                    "open_cam" => {
                        let _ = open_ai_studio_camera();
                    }
                    "quit" => {
                        hardware::set_awake_mode(false);
                        mcp_bridge::shutdown_all_sessions();
                        if let Ok(mut c) = tray_care.lock() {
                            c.save_if_needed(true);
                        }
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        if let Some(w) = tray.app_handle().get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            let _ = tray_builder.build(app)?;

            let loop_app = app.handle().clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_secs(15));
                let (temp_opt, cpu_opt) = if let Ok(mut eng) = bg_engine.lock() {
                    eng.tick_automation();
                    let st = eng.get_status();
                    (
                        st.temperature_celsius.map(|t| t as f64),
                        st.cpu_load_percent.map(|c| c as f64),
                    )
                } else {
                    (None, None)
                };

                if let Ok(mut care) = bg_care.lock() {
                    care.record_thermal_sample(temp_opt, cpu_opt);
                }

                if let Ok(mut sched) = bg_scheduler.lock() {
                    let _ = sched.evaluate_tick(&bg_engine, &bg_security, Some(&loop_app));
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // Fase 1
            set_expanded,
            close_window,
            get_system_status,
            get_automation_settings,
            save_automation_settings,
            free_up_memory,
            set_fan_mode,
            set_control_mode,
            update_myasus_controls,
            set_battery_mode,
            set_battery_limit,
            set_auto_refresh_rate,
            run_pc_boost,
            open_pc_manager,
            open_custom_tool,
            get_media_dance_state,
            set_music_dance_enabled,
            mcp_list_tools,
            mcp_call_tool,
            restore_auto_control,
            set_display_refresh_rate,
            sync_ghelper,
            set_awake_mode,
            open_myasus,
            open_ghelper,
            open_ai_studio_camera,
            open_task_manager,
            read_clipboard,
            get_memory_notes,
            add_memory_note,
            remove_memory_note,
            // Fase 2
            get_vision_settings,
            save_vision_settings,
            remove_provider_api_key,
            test_provider,
            chat_ai,
            abort_chat,
            analyze_screen,
            detect_ollama,
            start_ollama,
            // Fase 3
            list_scheduled_tasks,
            create_scheduled_task,
            toggle_scheduled_task,
            delete_scheduled_task,
            get_laptop_health_report,
            mark_maintenance_done,
            get_startup_status,
            set_startup_enabled,
            open_startup_settings,
            get_task_manager_snapshot,
            list_installed_apps,
            list_pending_approvals,
            request_approval,
            approve_action,
            reject_action,
            // Security Core & Dashboard Memory
            get_safety_settings,
            update_safety_settings,
            get_action_logs,
            get_dashboard_preferences,
            update_dashboard_preference,
            forget_dashboard_memory,
            export_dashboard_memory,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Omni Assistant Tauri v2");
}
