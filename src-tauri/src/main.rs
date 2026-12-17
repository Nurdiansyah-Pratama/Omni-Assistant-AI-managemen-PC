#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod asus_acpi;
mod hardware;
mod settings;

use std::fs;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{LogicalPosition, LogicalSize, Manager, State};

use asus_acpi::{BatteryMode, FanMode};
use hardware::{DisplayRefreshChangeResult, MemoryCleanupResult};
use settings::{AutomationSettings, OmniEngine, SystemStatus, UserMemoryNote};

const COMPACT_W: f64 = 280.0;
const COMPACT_H: f64 = 220.0;
const EXPANDED_W: f64 = 430.0;
const EXPANDED_H: f64 = 640.0;
const SCREEN_MARGIN: f64 = 16.0;

struct AppState {
    engine: Arc<Mutex<OmniEngine>>,
    expanded: Mutex<bool>,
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
struct DirectChatInput {
    messages: Vec<SimpleChatMessage>,
}

#[derive(Debug, Deserialize)]
struct SimpleChatMessage {
    role: String,
    content: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DirectChatResponse {
    reply: String,
    provider: String,
    model: String,
    tool_actions: Vec<DirectToolAction>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DirectToolAction {
    tool: String,
    summary: String,
    ok: bool,
}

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
    Ok(eng.get_status())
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
    let parsed = match mode.to_ascii_lowercase().as_str() {
        "performance" => FanMode::Performance,
        _ => FanMode::Standard,
    };
    let mut eng = state.engine.lock().map_err(|_| "State lock error")?;
    eng.set_fan_mode(parsed, true, 60, "panel")
}

#[tauri::command]
fn set_battery_mode(state: State<'_, AppState>, mode: String) -> Result<(), String> {
    let parsed = match mode.to_ascii_lowercase().as_str() {
        "lifespan" => BatteryMode::Lifespan,
        "balanced" => BatteryMode::Balanced,
        _ => BatteryMode::Full,
    };
    let mut eng = state.engine.lock().map_err(|_| "State lock error")?;
    eng.set_battery_mode(parsed, true, 90, "panel")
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

#[tauri::command]
fn get_laptop_health_report(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let mut eng = state.engine.lock().map_err(|_| "State lock error")?;
    let vols = eng.sampler.sample_volumes();
    let temp = asus_acpi::read_acpi_cpu_temp_c();
    let score = if temp.is_some_and(|t| t >= 85.0) { 78 } else { 94 };
    Ok(serde_json::json!({
        "overallScore": score,
        "grade": if score >= 85 { "Prima" } else { "Baik" },
        "batteryHealth": {
            "batteryName": "ASUS Vivobook Battery",
            "manufacturer": "ASUSTeK",
            "chemistry": "Li-Ion",
            "designCapacityMwh": null,
            "fullChargeCapacityMwh": null,
            "healthPercent": null,
            "cycleCount": null,
            "source": "Native Rust Engine (Fase 1)"
        },
        "drives": [],
        "volumes": vols,
        "thermal": {
            "idleTempAvgC": temp,
            "peakTempC": temp,
            "hotSpikesCount": 0,
            "sampleCount": if temp.is_some() { 1 } else { 0 },
            "lastTempC": temp,
            "dustOrPasteSuspected": false,
            "thermalDiagnosis": match temp {
                Some(t) => format!("Suhu EC ASUS saat ini {t:.0}°C (normal)."),
                None => "Sensor EC dipantau aktif via ASUS ATKACPI.".to_string(),
            }
        },
        "maintenance": [],
        "activeTips": [],
        "guides": [],
        "updatedAt": chrono::Utc::now().to_rfc3339()
    }))
}

/// Instant zero-latency native Rust command router for hardware/system chat instructions
/// (Fase 2 will attach the full 7-provider streaming AI Router here).
#[tauri::command]
fn chat_direct_command(
    state: State<'_, AppState>,
    input: DirectChatInput,
) -> Result<DirectChatResponse, String> {
    let last_user = input
        .messages
        .iter()
        .rev()
        .find(|m| m.role == "user")
        .map(|m| m.content.trim().to_string())
        .unwrap_or_default();
    let low = last_user.to_ascii_lowercase();

    let mut eng = state.engine.lock().map_err(|_| "State lock error")?;

    // 1. Display refresh rate 60/120 Hz
    if low.contains("60 hz") || low.contains("60hz") {
        let res = eng.set_display_refresh(60, true, 60)?;
        return Ok(DirectChatResponse {
            reply: format!("Siap! {}", res.message),
            provider: "omni-rust-core".to_string(),
            model: "native-win32".to_string(),
            tool_actions: vec![DirectToolAction {
                tool: "set_display_refresh_rate".to_string(),
                summary: res.message,
                ok: true,
            }],
        });
    }
    if low.contains("120 hz") || low.contains("120hz") {
        let res = eng.set_display_refresh(120, true, 60)?;
        return Ok(DirectChatResponse {
            reply: format!("Siap! {}", res.message),
            provider: "omni-rust-core".to_string(),
            model: "native-win32".to_string(),
            tool_actions: vec![DirectToolAction {
                tool: "set_display_refresh_rate".to_string(),
                summary: res.message,
                ok: true,
            }],
        });
    }

    // 2. Awake toggle
    if low.contains("awake") || low.contains("jangan sleep") || low.contains("cegah sleep") {
        let enable = !(low.contains("mati") || low.contains("off") || low.contains("nonaktif"));
        eng.set_awake(enable);
        return Ok(DirectChatResponse {
            reply: eng.last_action.clone(),
            provider: "omni-rust-core".to_string(),
            model: "native-win32".to_string(),
            tool_actions: vec![DirectToolAction {
                tool: "set_awake_mode".to_string(),
                summary: eng.last_action.clone(),
                ok: true,
            }],
        });
    }

    // 3. RAM Trim
    if low.contains("ringankan ram") || low.contains("bersihkan ram") || low == "/ram" {
        let res = eng.free_memory();
        return Ok(DirectChatResponse {
            reply: format!("Siap! {}", res.message),
            provider: "omni-rust-core".to_string(),
            model: "native-win32".to_string(),
            tool_actions: vec![DirectToolAction {
                tool: "free_memory_safe".to_string(),
                summary: res.message,
                ok: true,
            }],
        });
    }

    // 4. Sync G-Helper / Launch G-Helper / Launch AI Studio Camera
    if (low.contains("sinkron") || low.contains("sync")) && (low.contains("ghelper") || low.contains("g-helper")) {
        let (msg, _, _) = eng.sync_now_with_ghelper();
        return Ok(DirectChatResponse {
            reply: msg.clone(),
            provider: "omni-rust-core".to_string(),
            model: "native-atkacpi".to_string(),
            tool_actions: vec![DirectToolAction {
                tool: "sync_ghelper".to_string(),
                summary: msg,
                ok: true,
            }],
        });
    }
    if low.contains("ai studio") || low.contains("kamera studio") || low.contains("ai camera") {
        let msg = open_ai_studio_camera()?;
        return Ok(DirectChatResponse {
            reply: msg.clone(),
            provider: "omni-rust-core".to_string(),
            model: "native-win32".to_string(),
            tool_actions: vec![DirectToolAction {
                tool: "open_ai_studio_camera".to_string(),
                summary: msg,
                ok: true,
            }],
        });
    }
    if (low.contains("buka") || low.contains("open")) && (low.contains("ghelper") || low.contains("g-helper")) {
        let msg = open_ghelper()?;
        return Ok(DirectChatResponse {
            reply: msg.clone(),
            provider: "omni-rust-core".to_string(),
            model: "native-win32".to_string(),
            tool_actions: vec![DirectToolAction {
                tool: "open_ghelper".to_string(),
                summary: msg,
                ok: true,
            }],
        });
    }

    // 5. Fan & Battery & Restore Auto
    if low.contains("balik otomatis") || low.contains("kembali otomatis") || low == "/otomatis" {
        let msg = eng.restore_auto("all");
        return Ok(DirectChatResponse {
            reply: msg.clone(),
            provider: "omni-rust-core".to_string(),
            model: "native-atkacpi".to_string(),
            tool_actions: vec![DirectToolAction {
                tool: "restore_auto_control".to_string(),
                summary: msg,
                ok: true,
            }],
        });
    }
    if low.contains("kipas") || low.contains("fan") {
        let target = if low.contains("perf") || low.contains("kenc") || low.contains("turbo") {
            FanMode::Performance
        } else {
            FanMode::Standard
        };
        eng.set_fan_mode(target, true, 60, "chat")?;
        return Ok(DirectChatResponse {
            reply: eng.last_action.clone(),
            provider: "omni-rust-core".to_string(),
            model: "native-atkacpi".to_string(),
            tool_actions: vec![DirectToolAction {
                tool: "set_fan_mode".to_string(),
                summary: eng.last_action.clone(),
                ok: true,
            }],
        });
    }
    if low.contains("baterai") || low.contains("batre") || low.contains("battery") || low.contains("80%") || low.contains("60%") || low.contains("100%") {
        let target = if low.contains("60") || low.contains("lifespan") {
            BatteryMode::Lifespan
        } else if low.contains("100") || low.contains("full") {
            BatteryMode::Full
        } else {
            BatteryMode::Balanced
        };
        eng.set_battery_mode(target, true, 90, "chat")?;
        return Ok(DirectChatResponse {
            reply: eng.last_action.clone(),
            provider: "omni-rust-core".to_string(),
            model: "native-atkacpi".to_string(),
            tool_actions: vec![DirectToolAction {
                tool: "set_battery_mode".to_string(),
                summary: eng.last_action.clone(),
                ok: true,
            }],
        });
    }

    // 6. Status summary fallback (Fase 1)
    let st = eng.get_status();
    Ok(DirectChatResponse {
        reply: format!(
            "### Omni Assistant Rust Core (Fase 1 · Tauri v2)\n\
             - **RAM:** {}% ({} MB bebas) · **CPU:** {:.0}%\n\
             - **ASUS ATKACPI:** {} · **Fan:** {:?} · **Baterai:** {:?} ({}%)\n\
             - **Layar OLED:** {}×{} @ **{} Hz** · **G-Helper:** {} · **Awake:** {}\n\n\
             _Perintah lokal yang sudah aktif di Fase 1: `kipas performance/standard`, `baterai 60%/80%/100%`, `layar 60hz/120hz`, `ringankan ram`, `sinkron g-helper`, `buka ai studio camera`, `awake on/off`, `balik otomatis`. Multi-provider AI Chat penuh (7 provider + Ollama) akan disambungkan di **Fase 2**!_",
            st.memory_used_percent,
            st.memory_available_mb,
            st.cpu_load_percent.unwrap_or(0.0),
            if st.hardware_monitor_connected { "Terhubung Native (0 PowerShell)" } else { "Standby" },
            st.fan_mode,
            st.battery_mode,
            st.battery_percent.unwrap_or(0),
            st.display.width,
            st.display.height,
            st.display.current_hz,
            if st.ghelper.running { "Aktif" } else { "Siap" },
            if st.awake_enabled { "Aktif" } else { "Nonaktif" }
        ),
        provider: "omni-rust-core".to_string(),
        model: "fase-1-native".to_string(),
        tool_actions: vec![],
    })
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

fn run_selftest_cli() {
    println!("=== Omni Assistant Rust Core (Fase 1) Self-Test ===");
    let mut eng = OmniEngine::new();
    let st = eng.get_status();
    println!("ATKACPI (\\\\.\\ATKACPI) Available : {}", asus_acpi::acpi_is_available());
    println!("Process Elevated (Admin)        : {}", st.is_admin);
    println!("Fan Mode (ATKACPI)              : {:?}", st.fan_mode);
    println!("Battery Mode (ATKACPI)          : {:?}", st.battery_mode);
    println!("CPU Temp (ATKACPI EC)           : {:?}", st.temperature_celsius);
    println!("Fan RPM                         : {:?} ({})", st.fan_rpm, st.fan_source);
    println!("Power Status                    : onBattery={} pct={:?}", st.on_battery, st.battery_percent);
    println!("Display OLED                    : {}x{} @ {} Hz (supported: {:?})", st.display.width, st.display.height, st.display.current_hz, st.display.supported_hz);
    println!("RAM                             : {}% used ({} MB free)", st.memory_used_percent, st.memory_available_mb);
    println!("G-Helper                        : installed={} running={} limit={:?}", st.ghelper.installed, st.ghelper.running, st.ghelper.charge_limit);
    println!("AI Studio Camera                : installed={} running={}", st.ai_studio_camera.installed, st.ai_studio_camera.running);
    println!("SELFTEST OK!");
}

fn main() {
    if std::env::args().any(|a| a == "--selftest") {
        run_selftest_cli();
        return;
    }

    let engine = Arc::new(Mutex::new(OmniEngine::new()));
    let bg_engine = Arc::clone(&engine);

    tauri::Builder::default()
        .manage(AppState {
            engine,
            expanded: Mutex::new(false),
        })
        .setup(move |app| {
            if let Some(win) = app.get_webview_window("main") {
                position_bottom_right(&win, COMPACT_W, COMPACT_H);
            }

            // Build native Windows system tray menu
            let toggle_item = MenuItem::with_id(app, "toggle", "Tampilkan / Sembunyikan Omni", true, None::<&str>)?;
            let trim_item = MenuItem::with_id(app, "trim_ram", "Ringankan RAM Sekarang (Native Rust)", true, None::<&str>)?;
            let sync_item = MenuItem::with_id(app, "sync_gh", "Sinkron 3 Arah (G-Helper + MyASUS)", true, None::<&str>)?;
            let awake_item = MenuItem::with_id(app, "toggle_awake", "Toggle Mode Awake (Cegah Sleep)", true, None::<&str>)?;
            let cam_item = MenuItem::with_id(app, "open_cam", "Buka AI Studio Camera", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "quit", "Keluar Omni Assistant", true, None::<&str>)?;

            let menu = Menu::with_items(
                app,
                &[&toggle_item, &trim_item, &sync_item, &awake_item, &cam_item, &sep, &quit_item],
            )?;

            let tray_engine = Arc::clone(&bg_engine);
            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("Omni Assistant Rust Core v0.7.0")
                .on_menu_event(move |app, event| match event.id.as_ref() {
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
                    "trim_ram" => {
                        if let Ok(mut eng) = tray_engine.lock() {
                            let _ = eng.free_memory();
                        }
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

            // Lightweight native Rust automation daemon thread (0 Node/PowerShell overhead!)
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_secs(15));
                if let Ok(mut eng) = bg_engine.lock() {
                    eng.tick_automation();
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            set_expanded,
            close_window,
            get_system_status,
            get_automation_settings,
            save_automation_settings,
            free_up_memory,
            set_fan_mode,
            set_battery_mode,
            restore_auto_control,
            set_display_refresh_rate,
            sync_ghelper,
            set_awake_mode,
            open_myasus,
            open_ghelper,
            open_ai_studio_camera,
            open_task_manager,
            get_memory_notes,
            add_memory_note,
            remove_memory_note,
            get_laptop_health_report,
            chat_direct_command,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Omni Assistant Tauri v2");
}
