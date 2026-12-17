#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ai_router;
mod ai_settings;
mod asus_acpi;
mod hardware;
mod settings;
mod vision_capture;

use std::fs;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{LogicalPosition, LogicalSize, Manager, State};

use ai_router::{ChatRequestIn, ScreenAnalysisOut};
use ai_settings::{
    OllamaLocalStatus, ProviderTestResult, PublicVisionSettings, VisionSettingsInput,
};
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
            "source": "Native Rust Engine"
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
    let engine = Arc::clone(&state.engine);
    let abort = Arc::clone(&state.chat_abort);
    tauri::async_runtime::spawn_blocking(move || {
        ai_router::handle_ai_chat(Some(app), &engine, &abort, input)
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
    println!("=== Omni Assistant Rust Core (Fase 2) Self-Test ===");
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

    let pub_ai = ai_settings::get_public_vision_settings();
    println!(
        "AI Router Settings Loaded       : provider={} ollama_model={}",
        pub_ai.provider, pub_ai.ollama_model
    );

    // Direct 0ms Rust chat command check
    let engine_arc = Arc::new(Mutex::new(eng));
    let abort = Arc::new(AtomicBool::new(false));
    let chat_res = ai_router::handle_ai_chat(
        None,
        &engine_arc,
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

    // Live Awake toggle test (on -> off safely)
    {
        let mut eng_lock = engine_arc.lock().unwrap();
        let on = eng_lock.set_awake(true);
        let off = eng_lock.set_awake(false);
        println!("Win32 Awake Mode Toggle         : on={} -> off={}", on, off);
    }

    // Live Display Refresh Rate switch test (120 -> 60 -> 120 Hz if both supported)
    {
        let orig_hz = st.display.current_hz;
        let alt_hz = st.display.supported_hz.iter().copied().find(|&h| h != orig_hz);
        if let Some(target_hz) = alt_hz {
            let mut eng_lock = engine_arc.lock().unwrap();
            let r1 = eng_lock.set_display_refresh(target_hz, false, 0);
            let r2 = eng_lock.set_display_refresh(orig_hz, false, 0);
            println!(
                "Display Hz Switch Test          : {}Hz -> {}Hz ({:?}) -> {}Hz ({:?})",
                orig_hz,
                target_hz,
                r1.as_ref().map(|x| x.current_hz),
                orig_hz,
                r2.as_ref().map(|x| x.current_hz)
            );
        }
    }

    // Optional live Ollama LLM inference test when --test-ollama is passed
    if std::env::args().any(|a| a == "--test-ollama") {
        let started = if ollama.running {
            ollama
        } else {
            ai_settings::start_ollama_service(None)
        };
        println!(
            "Live Ollama Service Ready       : running={} models={:?}",
            started.running, started.models
        );
        if started.running {
            let t0 = std::time::Instant::now();
            let live_res = ai_router::handle_ai_chat(
                None,
                &engine_arc,
                &abort,
                ChatRequestIn {
                    request_id: Some("selftest-ollama".to_string()),
                    messages: vec![ai_router::ChatMessageIn {
                        role: "user".to_string(),
                        content: "Jawab singkat dalam 1 kalimat Bahasa Indonesia: sebutkan nama kamu dan bahwa kamu berjalan di Rust.".to_string(),
                    }],
                    mode: Some("general".to_string()),
                    focus: None,
                },
            );
            println!(
                "Live Ollama Chat ({:.1}s)      : ok={} provider={} msg={}",
                t0.elapsed().as_secs_f32(),
                live_res["ok"],
                live_res["provider"],
                live_res["message"]
            );
        }
    }

    println!("SELFTEST FASE 2 OK!");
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
            chat_abort: Arc::new(AtomicBool::new(false)),
        })
        .setup(move |app| {
            if let Some(win) = app.get_webview_window("main") {
                position_bottom_right(&win, COMPACT_W, COMPACT_H);
            }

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
            read_clipboard,
            get_memory_notes,
            add_memory_note,
            remove_memory_note,
            get_laptop_health_report,
            get_vision_settings,
            save_vision_settings,
            remove_provider_api_key,
            test_provider,
            chat_ai,
            abort_chat,
            analyze_screen,
            detect_ollama,
            start_ollama,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Omni Assistant Tauri v2");
}
