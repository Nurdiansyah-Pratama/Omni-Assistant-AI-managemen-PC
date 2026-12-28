//! 7-Provider Streaming AI Router + Vision Screenshot Analyzer + Agentic `<omni_tool>` Engine
//! Supports: OpenAI, Google Gemini, Anthropic Claude, Groq, OpenRouter, HuggingFace, and Local Ollama
//! with Auto-Router failover, Windows Schannel TLS, live Tauri streaming events, and 0ms direct commands.

use std::io::{BufRead, BufReader};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::Emitter;

use crate::ai_settings::{
    self, ProviderConnectionStatus, ProviderTestResult, ResolvedAiSettings,
};
use crate::asus_acpi;
use crate::asus_controls::MyAsusPatch;
use crate::laptop_care::LaptopCareEngine;
use crate::scheduler::{self, CreateScheduledTaskInput, TaskScheduler};
use crate::security_core::{self, ActionDecision, ActionRisk, ActionSource, SecurityCore};
use crate::settings::{self, OmniEngine, UserMemoryNote};
use crate::startup_and_tasks;
use crate::vision_capture;

#[derive(Clone)]
pub struct AiRuntimeContext {
    pub engine: Arc<Mutex<OmniEngine>>,
    pub scheduler: Arc<Mutex<TaskScheduler>>,
    pub care: Arc<Mutex<LaptopCareEngine>>,
    pub security: Arc<Mutex<SecurityCore>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessageIn {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRequestIn {
    pub request_id: Option<String>,
    pub messages: Vec<ChatMessageIn>,
    pub mode: Option<String>,
    pub focus: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutedToolAction {
    pub tool: String,
    pub summary: String,
    pub ok: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatStreamEventOut {
    pub request_id: String,
    #[serde(rename = "type")]
    pub event_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delta: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action: Option<ExecutedToolAction>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenAnalysisOut {
    pub captured_at: String,
    pub display_name: String,
    pub width: u32,
    pub height: u32,
    pub provider: String,
    pub analysis: String,
}

#[derive(Debug)]
struct ProviderErr {
    status_code: String,
    message: String,
    retryable: bool,
}

impl ProviderErr {
    fn new(status_code: &str, message: impl Into<String>, retryable: bool) -> Self {
        Self {
            status_code: status_code.to_string(),
            message: message.into(),
            retryable,
        }
    }
}

fn classify_ureq_error(provider: &str, err: ureq::Error) -> ProviderErr {
    match err {
        ureq::Error::Status(code, resp) => {
            let body = resp.into_string().unwrap_or_default();
            let snippet: String = body.chars().take(180).collect();
            match code {
                401 | 403 => ProviderErr::new(
                    "invalid_api_key",
                    format!("{provider}: API Key ditolak (HTTP {code})."),
                    false,
                ),
                404 => ProviderErr::new(
                    "model_not_available",
                    format!("{provider}: Model tidak ditemukan (HTTP 404)."),
                    true,
                ),
                429 => ProviderErr::new(
                    "quota_exceeded",
                    format!("{provider}: Kuota / rate limit tercapai (HTTP 429)."),
                    true,
                ),
                500 | 502 | 503 | 504 => ProviderErr::new(
                    "request_failed",
                    format!("{provider}: Server sedang padat (HTTP {code})."),
                    true,
                ),
                _ => ProviderErr::new(
                    "request_failed",
                    format!("{provider}: HTTP {code} ({snippet})"),
                    true,
                ),
            }
        }
        ureq::Error::Transport(t) => {
            let kind_str = format!("{:?}", t.kind());
            let is_timeout = kind_str.to_ascii_lowercase().contains("timeout");
            ProviderErr::new(
                if is_timeout { "timeout" } else { "request_failed" },
                format!("{provider}: Gagal menghubungi server ({kind_str})."),
                true,
            )
        }
    }
}

fn emit_stream(app: &Option<tauri::AppHandle>, evt: ChatStreamEventOut) {
    if let Some(handle) = app {
        let _ = handle.emit("assistant:chat-stream-event", evt);
    }
}

fn strip_think_tags(text: &str) -> String {
    let mut s = text.to_string();
    while let (Some(start), Some(end)) = (s.find("<think>"), s.find("</think>")) {
        if end >= start {
            s.replace_range(start..end + 8, "");
        } else {
            break;
        }
    }
    s.trim().to_string()
}

fn extract_tool_call(text: &str) -> Option<(String, Value)> {
    let cleaned = strip_think_tags(text);
    let open = cleaned.find("<omni_tool>")?;
    let close = cleaned[open..].find("</omni_tool>")?;
    let inner = cleaned[open + 11..open + close].trim();
    let v: Value = serde_json::from_str(inner).ok()?;
    let name = v.get("name")?.as_str()?.trim().to_string();
    if name.is_empty() {
        return None;
    }
    let args = v.get("args").cloned().unwrap_or_else(|| json!({}));
    Some((name, args))
}

fn strip_tool_blocks(text: &str) -> String {
    let mut s = strip_think_tags(text);
    while let (Some(open), Some(rel_close)) = (s.find("<omni_tool>"), s.find("</omni_tool>")) {
        if rel_close >= open {
            s.replace_range(open..rel_close + 12, "");
        } else {
            break;
        }
    }
    s.trim().to_string()
}

fn build_live_context(engine: &Arc<Mutex<OmniEngine>>) -> String {
    let Ok(mut eng) = engine.lock() else {
        return String::new();
    };
    let st = eng.get_status();
    let mut lines = vec![
        format!("RAM: {}% terpakai ({} MB bebas)", st.memory_used_percent, st.memory_available_mb),
        format!("CPU Load: {:.0}%", st.cpu_load_percent.unwrap_or(0.0)),
        format!(
            "Baterai: {}% ({}) | Mode cas: {:?} | Fan: {:?}",
            st.battery_percent.unwrap_or(0),
            if st.on_battery { "Baterai" } else { "Adaptor AC" },
            st.battery_mode,
            st.fan_mode
        ),
        format!(
            "Layar OLED: {}x{} @ {} Hz (Auto 60/120 Hz: {}) | Awake: {}",
            st.display.width,
            st.display.height,
            st.display.current_hz,
            if st.display.auto_refresh_rate_enabled { "ON" } else { "OFF" },
            if st.awake_enabled { "ON" } else { "OFF" }
        ),
        format!(
            "Mode Kontrol: Kipas={} · Baterai={} | G-Helper Live IPC: {} | AI Studio Camera: {} (Efek: {})",
            st.fan_control_mode.to_uppercase(),
            st.battery_control_mode.to_uppercase(),
            if st.ghelper_live_connected { "Tersambung 2-Arah Real-Time" } else if st.ghelper.running { "Aktif" } else { "Siap" },
            if st.ai_studio_camera.running { "Berjalan" } else { "Siap" },
            st.myasus.ai_camera_mode
        ),
        format!(
            "MyASUS/OLED: Touchpad={}, FnLock={}, Tru2Life={}, TargetMode={}, PixelRefresh={}, TaskbarHide={}, TaskbarTrans={}, Dimming={}%, Visual={}, Gamut={}, KbdSleep={} ({} mnt)",
            if st.myasus.touchpad_enabled { "Unlock" } else { "Lock" },
            if st.myasus.fn_lock { "Locked" } else { "Normal" },
            if st.myasus.tru2life_enabled { "ON" } else { "OFF" },
            if st.myasus.target_mode_enabled { "ON" } else { "OFF" },
            if st.myasus.oled_pixel_refresh { "ON" } else { "OFF" },
            if st.myasus.oled_taskbar_autohide { "ON" } else { "OFF" },
            if st.myasus.oled_taskbar_transparency { "ON" } else { "OFF" },
            st.myasus.oled_flicker_free_dimming,
            st.myasus.visual_mode,
            st.myasus.color_gamut,
            st.myasus.kbd_backlight_sleep_mode,
            st.myasus.kbd_backlight_timeout_minutes
        ),
    ];
    if let Some(t) = st.temperature_celsius {
        lines.push(format!(
            "Suhu CPU EC: {t:.0} C (Tren: {}, Throttling: {})",
            st.hardware_intel.thermal_trend.trend,
            if st.hardware_intel.throttling.suspected { "TERINDIKASI" } else { "Normal" }
        ));
    }
    if let Some(mhz) = st.hardware_intel.throttling.cpu_clock_mhz {
        lines.push(format!("CPU Clock: {mhz} MHz | Workload: {}", st.workload_summary));
    }
    if let Some(ref gpu_name) = st.hardware_intel.gpu.name {
        let mem_note = if st.hardware_intel.gpu.is_integrated {
            format!(
                "iGPU Dedicated {} MB + Shared {} MB",
                st.hardware_intel.gpu.dedicated_vram_mb.unwrap_or(0),
                st.hardware_intel.gpu.shared_memory_total_mb.unwrap_or(0)
            )
        } else {
            format!(
                "Dedicated VRAM {} MB",
                st.hardware_intel.gpu.dedicated_vram_mb.unwrap_or(0)
            )
        };
        lines.push(format!("GPU: {gpu_name} ({mem_note})"));
    }
    if !st.top_memory_processes.is_empty() {
        let top: Vec<String> = st
            .top_memory_processes
            .iter()
            .take(3)
            .map(|p| format!("{} ({} MB)", p.name, p.memory_mb))
            .collect();
        lines.push(format!("Proses RAM terbesar: {}", top.join(", ")));
    }
    lines.join("\n")
}

fn build_system_prompt(
    provider: &str,
    mode: &str,
    focus: Option<&str>,
    context: &str,
    enable_tools: bool,
) -> String {
    let mode_hint = match mode {
        "coding" => "Fokus pada debugging, struktur kode rapi, error handling, dan verifikasi.",
        "design" => "Fokus pada UI/UX, warna, layout, kontras, dan keterbacaan.",
        _ => "Jawab ringkas, praktis, terstruktur, dan langsung ke solusi.",
    };

    let tools_block = if !enable_tools {
        ""
    } else if provider == "ollama" {
        "Untuk aksi/status PC, balas HANYA 1 baris: <omni_tool>{\"name\":\"NAMA\",\"args\":{}}</omni_tool>\n\
         Tools: get_system_status({}), boost_pc({}), free_memory_safe({}), open_pc_manager({}), set_control_mode({\"target\":\"all\"|\"fan\"|\"battery\",\"mode\":\"auto\"|\"manual\"}), \
         set_fan_mode({\"mode\":\"whisper\"|\"standard\"|\"performance\"}), \
         set_battery_mode({\"mode\":\"full\"|\"balanced\"|\"lifespan\"}), set_display_refresh_rate({\"hz\":60|120}), \
         set_myasus_control({\"fnLock\":bool,\"touchpadEnabled\":bool,\"tru2lifeEnabled\":bool,\"targetModeEnabled\":bool,\"oledPixelRefresh\":bool,\"oledTaskbarAutohide\":bool,\"oledTaskbarTransparency\":bool,\"oledFlickerFreeDimming\":0..100,\"visualMode\":\"default\"|\"vivid\"|\"manual\"|\"eyecare\"|\"ereading\",\"colorGamut\":\"native\"|\"srgb\"|\"dcip3\"|\"displayp3\",\"kbdBacklightSleepMode\":\"never\"|\"ac_and_battery\"|\"battery_only\",\"kbdBacklightTimeoutMinutes\":5,\"aiCameraMode\":\"off\"|\"lighting\"|\"blur\"|\"motion_tracking\",\"micMuted\":bool,\"speakerMuted\":bool}), \
         set_awake_mode({\"enabled\":true|false}), sync_ghelper({}), open_ghelper({}), open_ai_studio_camera({}), \
         open_custom_tool({\"tool\":\"concat\"|\"figcraft\"|\"live_wallpaper\"|\"yogurt\"|\"yazi\"|\"bottom\"|\"rclone\"|\"crystaldiskinfo\"|\"system_informer\",\"filePath\":\"opsional (atau pause|mute|stop|daemon utk live_wallpaper)\"}), \
         concat_list_tools({}), concat_call({\"tool\":\"NAMA\",\"arguments\":{}}), \
         figcraft_list_tools({}), figcraft_call({\"tool\":\"NAMA\",\"arguments\":{}}), \
         run_rclone({\"args\":[\"listremotes\"]}), \
         open_myasus({}), restore_auto_control({\"target\":\"all\"}), read_clipboard({}), save_memory_note({\"note\":\"...\"})."
    } else {
        "Kamu memiliki akses ke tool native Rust Omni Assistant yang tersinkron 2-arah real-time ke G-Helper Omni Edition, Microsoft PC Manager, serta **MCP Operator langsung** ke **Concat** (video editor pengganti CapCut) & **FigCraft** (desain UI pengganti Figma). Kamu bisa menjalankan hingga 8 langkah berantai! Untuk memanggil tool, balas HANYA dengan satu blok:\n\
         <omni_tool>{\"name\":\"NAMA_TOOL\",\"args\":{}}</omni_tool>\n\
         Tool tersedia:\n\
         - get_system_status: {}\n\
         - boost_pc: {} (PC Boost ala Microsoft PC Manager: bersihkan RAM working set + file %TEMP% aman, sinkron live ke G-Helper)\n\
         - open_pc_manager: {}\n\
         - open_custom_tool: {\"tool\":\"concat\"|\"figcraft\"|\"live_wallpaper\"|\"yogurt\"|\"yazi\"|\"bottom\"|\"rclone\"|\"crystaldiskinfo\"|\"system_informer\",\"filePath\":\"opsional (atau pause|mute|reload|stop|daemon untuk live_wallpaper)\"}\n\
         - concat_list_tools: {} (lihat daftar 50 tool MCP video editing Concat sebelum mengedit)\n\
         - concat_call: {\"tool\":\"project_create|project_list|media_import|clip_add|title_add|captions_add|clip_trim|project_save|export_start|...\",\"arguments\":{}} (operasikan Concat video editor langsung via MCP!)\n\
         - figcraft_list_tools: {} (lihat daftar 27 tool MCP desain UI FigCraft & folder kerja agent sebelum mendesain)\n\
         - figcraft_call: {\"tool\":\"create_node|set_properties|batch|mermaid_to_board|inspect_document|save_file|export|...\",\"arguments\":{}} (operasikan FigCraft UI design langsung via MCP!)\n\
         - run_rclone: {\"args\":[\"version\"|\"listremotes\"|\"lsd\"|...]} (jalankan perintah CLI rclone langsung)\n\
         - free_memory_safe: {}\n\
         - set_control_mode: {\"target\":\"all\"|\"fan\"|\"battery\",\"mode\":\"auto\"|\"manual\"}\n\
         - set_fan_mode: {\"mode\":\"whisper\"|\"standard\"|\"performance\",\"durationMinutes\":60}\n\
         - set_battery_mode: {\"mode\":\"full\"|\"balanced\"|\"lifespan\",\"durationMinutes\":90}\n\
         - set_display_refresh_rate: {\"hz\":60|120,\"durationMinutes\":60}\n\
         - set_myasus_control: {\"fnLock\":bool,\"touchpadEnabled\":bool,\"tru2lifeEnabled\":bool,\"targetModeEnabled\":bool,\"oledPixelRefresh\":bool,\"oledTaskbarAutohide\":bool,\"oledTaskbarTransparency\":bool,\"oledFlickerFreeDimming\":0..100,\"visualMode\":\"default\"|\"vivid\"|\"manual\"|\"eyecare\"|\"ereading\",\"colorGamut\":\"native\"|\"srgb\"|\"dcip3\"|\"displayp3\",\"kbdBacklightSleepMode\":\"never\"|\"ac_and_battery\"|\"battery_only\",\"kbdBacklightTimeoutMinutes\":5,\"aiCameraMode\":\"off\"|\"lighting\"|\"blur\"|\"motion_tracking\",\"micMuted\":bool,\"speakerMuted\":bool}\n\
         - set_awake_mode: {\"enabled\":true|false}\n\
         - restore_auto_control: {\"target\":\"all\"|\"fan\"|\"battery\"}\n\
         - sync_ghelper: {}\n\
         - open_ghelper: {}\n\
         - open_myasus: {}\n\
         - open_ai_studio_camera: {}\n\
         - open_task_manager: {}\n\
         - read_clipboard: {}\n\
         - save_memory_note: {\"note\":\"...\"}\n\
         - list_memory_notes: {}\n\
         - analyze_screen: {\"mode\":\"general\"|\"coding\"|\"design\",\"focus\":\"opsional\"}\n\
         - create_scheduled_task: {\"triggerType\":\"battery_gte\"|\"battery_lte\"|\"ram_gte\"|\"cpu_temp_gte\"|\"timer\",\"threshold\":100,\"delayMinutes\":60,\"actionType\":\"set_battery_mode\"|\"set_fan_mode\"|\"free_memory_safe\"|\"notify\",\"actionArgs\":{\"mode\":\"balanced\"}}\n\
         - list_scheduled_tasks: {}\n\
         - delete_scheduled_task: {\"id\":\"task-id atau all\"}\n\
         - get_laptop_health: {}\n\
         - record_maintenance_done: {\"itemId\":\"fan_cleaning\"|\"thermal_paste\"|\"battery_care\"|\"storage_cleanup\"|\"system_updates\"}\n\
         - inspect_task_manager: {}\n\
         - set_windows_startup: {\"enabled\":true|false}\n\
         Jika tidak perlu tool, jawab langsung dalam Bahasa Indonesia."
    };

    let mut parts = vec![
        "Kamu adalah Omni Assistant (Native Rust + Tauri v2), AI desktop co-pilot & manajer hardware ASUS pintar. Jawab dalam Bahasa Indonesia yang ringkas, natural, dan akurat.".to_string(),
        mode_hint.to_string(),
    ];
    if let Some(f) = focus.map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(format!("Fokus user: {f}"));
    }
    if !context.is_empty() {
        parts.push(format!("--- KONTEKS PC SAAT INI ---\n{context}"));
    }
    if !tools_block.is_empty() {
        parts.push(tools_block.to_string());
    }
    parts.join("\n\n")
}

fn should_attach_tools_for_ollama(user_text: &str) -> bool {
    let low = user_text.to_ascii_lowercase();
    let keywords = [
        "cek", "status", "suhu", "ram", "cpu", "kipas", "fan", "whisper", "silent", "turbo",
        "baterai", "batre", "layar", "hz", "refresh", "awake", "sleep", "ghelper", "g-helper",
        "kamera", "camera", "clipboard", "catat", "ingat", "otomatis", "manual", "ubah", "ganti",
        "buka", "touchpad", "fn", "oled", "taskbar", "tru2life", "target mode", "backlight",
        "dimming", "gamut", "visual", "pixel", "myasus", "nyala", "mati", "kunci", "aktif",
        "boost", "pc manager", "pcmanager", "mute", "mic", "speaker", "suara",
        "yogurt", "yazi", "file manager", "bottom", "btm", "rclone", "crystaldisk", "smart ssd", "system informer",
        "concat", "capcut", "video", "edit video", "figcraft", "figma", "desain", "design", "ui",
        "wallpaper", "live wallpaper",
    ];
    keywords.iter().any(|k| low.contains(k))
}

fn execute_local_tool(
    ctx: &AiRuntimeContext,
    name: &str,
    args: &Value,
    settings: &ResolvedAiSettings,
) -> (ExecutedToolAction, String) {
    // Unified Security Core gate for EVERY tool invoked from AI Chat / Direct Commands
    let cooldown_secs = match name {
        "boost_pc" | "free_memory_safe" => 20,
        _ => 0,
    };
    let decision = if let Ok(mut sec) = ctx.security.lock() {
        sec.authorize(name, ActionSource::Chat, cooldown_secs, false)
    } else {
        ActionDecision::Deny("Security Core lock error.".to_string())
    };

    match decision {
        ActionDecision::Deny(reason) => {
            return (
                ExecutedToolAction {
                    tool: name.to_string(),
                    summary: reason.clone(),
                    ok: false,
                },
                reason,
            );
        }
        ActionDecision::DryRun(msg) => {
            return (
                ExecutedToolAction {
                    tool: name.to_string(),
                    summary: msg.clone(),
                    ok: true,
                },
                msg,
            );
        }
        ActionDecision::Allow => {}
    }

    let (action_out, model_out) = execute_local_tool_inner(ctx, name, args, settings);

    if security_core::classify_action_risk(name) != ActionRisk::ReadOnly {
        if let Ok(mut sec) = ctx.security.lock() {
            sec.record_outcome(name, ActionSource::Chat, action_out.ok, &action_out.summary);
        }
    }

    (action_out, model_out)
}

fn execute_local_tool_inner(
    ctx: &AiRuntimeContext,
    name: &str,
    args: &Value,
    settings: &ResolvedAiSettings,
) -> (ExecutedToolAction, String) {
    let engine = &ctx.engine;
    match name {
        "get_system_status" => {
            let summary = build_live_context(engine);
            (
                ExecutedToolAction {
                    tool: name.to_string(),
                    summary: "Status PC dibaca native Rust".to_string(),
                    ok: true,
                },
                summary,
            )
        }
        "boost_pc" => {
            if let Ok(mut eng) = engine.lock() {
                let res = eng.run_pc_boost("chat");
                (
                    ExecutedToolAction {
                        tool: name.to_string(),
                        summary: res.message.clone(),
                        ok: true,
                    },
                    res.message,
                )
            } else {
                (
                    ExecutedToolAction {
                        tool: name.to_string(),
                        summary: "State lock error".to_string(),
                        ok: false,
                    },
                    "Gagal menjalankan PC Boost.".to_string(),
                )
            }
        }
        "open_pc_manager" => match crate::hardware::open_pc_manager_native() {
            Ok(msg) => (
                ExecutedToolAction {
                    tool: name.to_string(),
                    summary: msg.clone(),
                    ok: true,
                },
                msg,
            ),
            Err(e) => (
                ExecutedToolAction {
                    tool: name.to_string(),
                    summary: e.clone(),
                    ok: false,
                },
                e,
            ),
        },
        "open_custom_tool" => {
            let tool_id = args["tool"].as_str().unwrap_or("").trim();
            let file_path = args["filePath"].as_str().or_else(|| args["path"].as_str());
            match crate::hardware::open_custom_tool_with_path(tool_id, file_path) {
                Ok(msg) => (
                    ExecutedToolAction {
                        tool: name.to_string(),
                        summary: msg.clone(),
                        ok: true,
                    },
                    msg,
                ),
                Err(e) => (
                    ExecutedToolAction {
                        tool: name.to_string(),
                        summary: e.clone(),
                        ok: false,
                    },
                    e,
                ),
            }
        }
        "concat_list_tools" => match crate::mcp_bridge::list_mcp_tools("concat") {
            Ok(out) => (
                ExecutedToolAction {
                    tool: name.to_string(),
                    summary: "Daftar tool MCP Concat dibaca".to_string(),
                    ok: true,
                },
                out,
            ),
            Err(e) => (
                ExecutedToolAction {
                    tool: name.to_string(),
                    summary: e.clone(),
                    ok: false,
                },
                e,
            ),
        },
        "concat_call" => {
            let sub_tool = args["tool"].as_str().unwrap_or("").trim();
            let sub_args = args.get("arguments").cloned().unwrap_or_else(|| json!({}));
            match crate::mcp_bridge::call_mcp_tool("concat", sub_tool, sub_args) {
                Ok(out) => (
                    ExecutedToolAction {
                        tool: format!("concat:{sub_tool}"),
                        summary: format!("Concat MCP `{sub_tool}` berhasil"),
                        ok: true,
                    },
                    out,
                ),
                Err(e) => (
                    ExecutedToolAction {
                        tool: format!("concat:{sub_tool}"),
                        summary: e.clone(),
                        ok: false,
                    },
                    e,
                ),
            }
        }
        "figcraft_list_tools" => match crate::mcp_bridge::list_mcp_tools("figcraft") {
            Ok(out) => (
                ExecutedToolAction {
                    tool: name.to_string(),
                    summary: "Daftar tool MCP FigCraft dibaca".to_string(),
                    ok: true,
                },
                out,
            ),
            Err(e) => (
                ExecutedToolAction {
                    tool: name.to_string(),
                    summary: e.clone(),
                    ok: false,
                },
                e,
            ),
        },
        "figcraft_call" => {
            let sub_tool = args["tool"].as_str().unwrap_or("").trim();
            let sub_args = args.get("arguments").cloned().unwrap_or_else(|| json!({}));
            match crate::mcp_bridge::call_mcp_tool("figcraft", sub_tool, sub_args) {
                Ok(out) => (
                    ExecutedToolAction {
                        tool: format!("figcraft:{sub_tool}"),
                        summary: format!("FigCraft MCP `{sub_tool}` berhasil"),
                        ok: true,
                    },
                    out,
                ),
                Err(e) => (
                    ExecutedToolAction {
                        tool: format!("figcraft:{sub_tool}"),
                        summary: e.clone(),
                        ok: false,
                    },
                    e,
                ),
            }
        }
        "run_rclone" => {
            let cli_args: Vec<String> = args["args"]
                .as_array()
                .map(|arr| arr.iter().filter_map(|v| v.as_str().map(String::from)).collect())
                .unwrap_or_default();
            match crate::mcp_bridge::run_rclone_cli(&cli_args) {
                Ok(out) => (
                    ExecutedToolAction {
                        tool: name.to_string(),
                        summary: format!("rclone {} selesai", cli_args.join(" ")),
                        ok: true,
                    },
                    out,
                ),
                Err(e) => (
                    ExecutedToolAction {
                        tool: name.to_string(),
                        summary: e.clone(),
                        ok: false,
                    },
                    e,
                ),
            }
        }
        "free_memory_safe" => {
            if let Ok(mut eng) = engine.lock() {
                let res = eng.free_memory();
                (
                    ExecutedToolAction {
                        tool: name.to_string(),
                        summary: res.message.clone(),
                        ok: true,
                    },
                    res.message,
                )
            } else {
                (
                    ExecutedToolAction {
                        tool: name.to_string(),
                        summary: "State lock error".to_string(),
                        ok: false,
                    },
                    "Gagal mengunci state.".to_string(),
                )
            }
        }
        "set_control_mode" => {
            let raw_mode = args["mode"].as_str().unwrap_or("");
            let target = args["target"].as_str().unwrap_or("all");
            let mode = match security_core::validate_control_mode(raw_mode) {
                Ok(m) => m,
                Err(e) => {
                    return (
                        ExecutedToolAction { tool: name.to_string(), summary: e.clone(), ok: false },
                        e,
                    );
                }
            };
            if let Ok(mut eng) = engine.lock() {
                let msg = eng.set_control_mode_target(target, mode, "chat");
                (
                    ExecutedToolAction { tool: name.to_string(), summary: msg.clone(), ok: true },
                    msg,
                )
            } else {
                (
                    ExecutedToolAction { tool: name.to_string(), summary: "Lock error".to_string(), ok: false },
                    "Gagal mengubah mode kontrol.".to_string(),
                )
            }
        }
        "set_myasus_control" => {
            match serde_json::from_value::<MyAsusPatch>(args.clone()) {
                Ok(patch) => {
                    if let Ok(mut eng) = engine.lock() {
                        let msg = eng.update_myasus_controls(patch, "chat");
                        (
                            ExecutedToolAction { tool: name.to_string(), summary: msg.clone(), ok: true },
                            msg,
                        )
                    } else {
                        (
                            ExecutedToolAction { tool: name.to_string(), summary: "Lock error".to_string(), ok: false },
                            "Gagal mengunci state.".to_string(),
                        )
                    }
                }
                Err(e) => (
                    ExecutedToolAction { tool: name.to_string(), summary: format!("Argumen tidak valid: {e}"), ok: false },
                    format!("Argumen pengaturan ASUS tidak valid: {e}"),
                ),
            }
        }
        "open_myasus" => {
            let res = asus_acpi::open_shell_target(
                r"shell:AppsFolder\B9ECED6F.ASUSPCAssistant_qmba6cd70vzyy!App",
            )
            .map(|_| "MyASUS dibuka.".to_string());
            match res {
                Ok(msg) => (ExecutedToolAction { tool: name.to_string(), summary: msg.clone(), ok: true }, msg),
                Err(e) => (ExecutedToolAction { tool: name.to_string(), summary: e.clone(), ok: false }, e),
            }
        }
        "set_fan_mode" => {
            let mode = match security_core::validate_fan_mode(args["mode"].as_str().unwrap_or("")) {
                Ok(m) => m,
                Err(e) => {
                    return (
                        ExecutedToolAction { tool: name.to_string(), summary: e.clone(), ok: false },
                        e,
                    );
                }
            };
            let mins = match security_core::validate_duration_minutes(args["durationMinutes"].as_u64(), 60) {
                Ok(m) => m,
                Err(e) => {
                    return (
                        ExecutedToolAction { tool: name.to_string(), summary: e.clone(), ok: false },
                        e,
                    );
                }
            };
            match engine.lock().map_err(|_| "Lock error".to_string()).and_then(|mut eng| {
                eng.set_fan_mode(mode, true, mins, "chat")?;
                Ok(eng.last_action.clone())
            }) {
                Ok(msg) => (
                    ExecutedToolAction { tool: name.to_string(), summary: msg.clone(), ok: true },
                    msg,
                ),
                Err(e) => (
                    ExecutedToolAction { tool: name.to_string(), summary: e.clone(), ok: false },
                    e,
                ),
            }
        }
        "set_battery_mode" => {
            let mode = match security_core::validate_battery_mode(args["mode"].as_str().unwrap_or("")) {
                Ok(m) => m,
                Err(e) => {
                    return (
                        ExecutedToolAction { tool: name.to_string(), summary: e.clone(), ok: false },
                        e,
                    );
                }
            };
            let mins = match security_core::validate_duration_minutes(args["durationMinutes"].as_u64(), 90) {
                Ok(m) => m,
                Err(e) => {
                    return (
                        ExecutedToolAction { tool: name.to_string(), summary: e.clone(), ok: false },
                        e,
                    );
                }
            };
            match engine.lock().map_err(|_| "Lock error".to_string()).and_then(|mut eng| {
                eng.set_battery_mode(mode, true, mins, "chat")?;
                Ok(eng.last_action.clone())
            }) {
                Ok(msg) => (
                    ExecutedToolAction { tool: name.to_string(), summary: msg.clone(), ok: true },
                    msg,
                ),
                Err(e) => (
                    ExecutedToolAction { tool: name.to_string(), summary: e.clone(), ok: false },
                    e,
                ),
            }
        }
        "set_display_refresh_rate" => {
            let hz = match security_core::validate_refresh_rate(args["hz"].as_u64()) {
                Ok(h) => h,
                Err(e) => {
                    return (
                        ExecutedToolAction { tool: name.to_string(), summary: e.clone(), ok: false },
                        e,
                    );
                }
            };
            let mins = match security_core::validate_duration_minutes(args["durationMinutes"].as_u64(), 60) {
                Ok(m) => m,
                Err(e) => {
                    return (
                        ExecutedToolAction { tool: name.to_string(), summary: e.clone(), ok: false },
                        e,
                    );
                }
            };
            match engine.lock().map_err(|_| "Lock error".to_string()).and_then(|mut eng| {
                let res = eng.set_display_refresh(hz, true, mins)?;
                Ok(res.message)
            }) {
                Ok(msg) => (
                    ExecutedToolAction { tool: name.to_string(), summary: msg.clone(), ok: true },
                    msg,
                ),
                Err(e) => (
                    ExecutedToolAction { tool: name.to_string(), summary: e.clone(), ok: false },
                    e,
                ),
            }
        }
        "set_awake_mode" => {
            let enabled = args["enabled"].as_bool().unwrap_or(true);
            if let Ok(mut eng) = engine.lock() {
                eng.set_awake(enabled);
                let msg = eng.last_action.clone();
                (
                    ExecutedToolAction { tool: name.to_string(), summary: msg.clone(), ok: true },
                    msg,
                )
            } else {
                (
                    ExecutedToolAction { tool: name.to_string(), summary: "Lock error".to_string(), ok: false },
                    "Gagal mengubah Awake.".to_string(),
                )
            }
        }
        "restore_auto_control" => {
            let target = args["target"].as_str().unwrap_or("all");
            if let Ok(mut eng) = engine.lock() {
                let msg = eng.restore_auto(target);
                (
                    ExecutedToolAction { tool: name.to_string(), summary: msg.clone(), ok: true },
                    msg,
                )
            } else {
                (
                    ExecutedToolAction { tool: name.to_string(), summary: "Lock error".to_string(), ok: false },
                    "Gagal reset otomatis.".to_string(),
                )
            }
        }
        "sync_ghelper" => {
            if let Ok(mut eng) = engine.lock() {
                let (msg, _, _) = eng.sync_now_with_ghelper();
                (
                    ExecutedToolAction { tool: name.to_string(), summary: msg.clone(), ok: true },
                    msg,
                )
            } else {
                (
                    ExecutedToolAction { tool: name.to_string(), summary: "Lock error".to_string(), ok: false },
                    "Gagal sinkron G-Helper.".to_string(),
                )
            }
        }
        "open_ghelper" => {
            let res = asus_acpi::find_ghelper_exe()
                .ok_or_else(|| "G-Helper belum ditemukan.".to_string())
                .and_then(|p| asus_acpi::launch_exe_detached(&p).map(|_| "G-Helper dibuka.".to_string()));
            match res {
                Ok(msg) => (ExecutedToolAction { tool: name.to_string(), summary: msg.clone(), ok: true }, msg),
                Err(e) => (ExecutedToolAction { tool: name.to_string(), summary: e.clone(), ok: false }, e),
            }
        }
        "open_ai_studio_camera" => {
            let res = asus_acpi::find_ai_studio_camera_exe()
                .ok_or_else(|| "AI_Studio_Camera.exe belum ditemukan.".to_string())
                .and_then(|p| asus_acpi::launch_exe_detached(&p).map(|_| "AI Studio Camera dibuka.".to_string()));
            match res {
                Ok(msg) => (ExecutedToolAction { tool: name.to_string(), summary: msg.clone(), ok: true }, msg),
                Err(e) => (ExecutedToolAction { tool: name.to_string(), summary: e.clone(), ok: false }, e),
            }
        }
        "open_task_manager" => {
            let res = asus_acpi::open_shell_target("taskmgr.exe").map(|_| "Task Manager dibuka.".to_string());
            match res {
                Ok(msg) => (ExecutedToolAction { tool: name.to_string(), summary: msg.clone(), ok: true }, msg),
                Err(e) => (ExecutedToolAction { tool: name.to_string(), summary: e.clone(), ok: false }, e),
            }
        }
        "read_clipboard" => {
            let clip = vision_capture::read_clipboard_text();
            if clip.is_empty() {
                (
                    ExecutedToolAction { tool: name.to_string(), summary: "Clipboard kosong".to_string(), ok: false },
                    "Clipboard saat ini kosong.".to_string(),
                )
            } else {
                (
                    ExecutedToolAction { tool: name.to_string(), summary: format!("Clipboard dibaca ({} kar)", clip.len()), ok: true },
                    clip,
                )
            }
        }
        "save_memory_note" => {
            let note = args["note"].as_str().unwrap_or("").trim().to_string();
            if note.is_empty() {
                return (
                    ExecutedToolAction { tool: name.to_string(), summary: "Catatan kosong".to_string(), ok: false },
                    "Catatan tidak boleh kosong.".to_string(),
                );
            }
            let path = settings::user_data_dir().join("notes.json");
            let mut notes: Vec<UserMemoryNote> = std::fs::read_to_string(&path)
                .ok()
                .and_then(|r| serde_json::from_str(&r).ok())
                .unwrap_or_default();
            notes.push(UserMemoryNote {
                id: format!("note-{}", chrono::Utc::now().timestamp_millis()),
                note: note.clone(),
                created_at: chrono::Utc::now().to_rfc3339(),
            });
            let _ = std::fs::write(path, serde_json::to_string_pretty(&notes).unwrap_or_default());
            (
                ExecutedToolAction { tool: name.to_string(), summary: format!("Tersimpan: {note}"), ok: true },
                format!("Catatan tersimpan: {note}"),
            )
        }
        "list_memory_notes" => {
            let path = settings::user_data_dir().join("notes.json");
            let notes: Vec<UserMemoryNote> = std::fs::read_to_string(&path)
                .ok()
                .and_then(|r| serde_json::from_str(&r).ok())
                .unwrap_or_default();
            let text = if notes.is_empty() {
                "Belum ada catatan tersimpan.".to_string()
            } else {
                notes.iter().map(|n| format!("- {}", n.note)).collect::<Vec<_>>().join("\n")
            };
            (
                ExecutedToolAction { tool: name.to_string(), summary: format!("{} catatan", notes.len()), ok: true },
                text,
            )
        }
        "analyze_screen" => {
            let mode = args["mode"].as_str().unwrap_or("general");
            let focus = args["focus"].as_str();
            match analyze_screen_with_settings(settings, mode, focus) {
                Ok(out) => (
                    ExecutedToolAction { tool: name.to_string(), summary: format!("Layar dianalisis ({})", out.provider), ok: true },
                    out.analysis,
                ),
                Err(e) => (
                    ExecutedToolAction { tool: name.to_string(), summary: e.clone(), ok: false },
                    e,
                ),
            }
        }
        "create_scheduled_task" => {
            let input = CreateScheduledTaskInput {
                title: args["title"].as_str().map(str::to_string),
                trigger_type: args["triggerType"].as_str().unwrap_or("timer").to_string(),
                threshold: args["threshold"].as_f64(),
                delay_minutes: args["delayMinutes"].as_u64().map(|v| v as u32),
                action_type: args["actionType"].as_str().unwrap_or("notify").to_string(),
                action_args: Some(args["actionArgs"].clone()),
                repeat: args["repeat"].as_bool(),
            };
            if let Ok(mut sched) = ctx.scheduler.lock() {
                let created = sched.create(input);
                let msg = format!("Tugas otomatis dibuat: {} (status: {}).", created.title, created.status);
                (ExecutedToolAction { tool: name.to_string(), summary: msg.clone(), ok: true }, msg)
            } else {
                (ExecutedToolAction { tool: name.to_string(), summary: "Lock error".to_string(), ok: false }, "Gagal menyimpan tugas.".to_string())
            }
        }
        "list_scheduled_tasks" => {
            if let Ok(sched) = ctx.scheduler.lock() {
                let list = sched.list();
                let text = if list.is_empty() {
                    "Belum ada tugas terjadwal aktif.".to_string()
                } else {
                    list.iter()
                        .take(10)
                        .map(|t| format!("- [{}] {} ({})", t.status, t.title, t.id))
                        .collect::<Vec<_>>()
                        .join("\n")
                };
                (ExecutedToolAction { tool: name.to_string(), summary: format!("{} tugas", list.len()), ok: true }, text)
            } else {
                (ExecutedToolAction { tool: name.to_string(), summary: "Lock error".to_string(), ok: false }, "Gagal membaca jadwal.".to_string())
            }
        }
        "delete_scheduled_task" => {
            let id = args["id"].as_str().unwrap_or("all");
            if let Ok(mut sched) = ctx.scheduler.lock() {
                let res = sched.delete(id);
                let msg = format!("Dihapus {} tugas terjadwal (tersisa {}).", res.removed, res.remaining.len());
                (ExecutedToolAction { tool: name.to_string(), summary: msg.clone(), ok: true }, msg)
            } else {
                (ExecutedToolAction { tool: name.to_string(), summary: "Lock error".to_string(), ok: false }, "Gagal menghapus jadwal.".to_string())
            }
        }
        "get_laptop_health" => {
            let (vols, temp) = if let Ok(mut eng) = engine.lock() {
                (eng.sampler.sample_volumes(), asus_acpi::read_acpi_cpu_temp_c())
            } else {
                (Vec::new(), None)
            };
            if let Ok(mut care) = ctx.care.lock() {
                let rep = care.build_report(vols, temp.map(|t| t as f64), false);
                let bat_txt = match rep.battery_health.health_percent {
                    Some(p) => format!("{p}% ({} / {} mWh)", rep.battery_health.full_charge_capacity_mwh.unwrap_or(0), rep.battery_health.design_capacity_mwh.unwrap_or(0)),
                    None => "Tidak terbaca".to_string(),
                };
                let summary = format!(
                    "Skor Kesehatan Laptop: {}/100 ({})\nBaterai: {}\nTermal: {}",
                    rep.overall_score, rep.grade, bat_txt, rep.thermal.thermal_diagnosis
                );
                (ExecutedToolAction { tool: name.to_string(), summary: format!("Skor {}/100 ({})", rep.overall_score, rep.grade), ok: true }, summary)
            } else {
                (ExecutedToolAction { tool: name.to_string(), summary: "Lock error".to_string(), ok: false }, "Gagal membaca laporan kesehatan.".to_string())
            }
        }
        "record_maintenance_done" => {
            let item_id = match security_core::validate_maintenance_id(args["itemId"].as_str().unwrap_or("")) {
                Ok(id) => id,
                Err(e) => {
                    return (
                        ExecutedToolAction { tool: name.to_string(), summary: e.clone(), ok: false },
                        e,
                    );
                }
            };
            let note = args["note"].as_str().map(str::to_string);
            if let Ok(mut care) = ctx.care.lock() {
                care.mark_maintenance_done(item_id, note);
                let msg = format!("Perawatan '{item_id}' berhasil dicatat selesai hari ini.");
                (ExecutedToolAction { tool: name.to_string(), summary: msg.clone(), ok: true }, msg)
            } else {
                (ExecutedToolAction { tool: name.to_string(), summary: "Lock error".to_string(), ok: false }, "Gagal mencatat perawatan.".to_string())
            }
        }
        "inspect_task_manager" => {
            let snap = startup_and_tasks::get_task_manager_snapshot();
            let top5: Vec<String> = snap
                .top_processes
                .iter()
                .take(5)
                .map(|p| format!("{} ({} MB, PID {})", p.name, p.memory_mb, p.pid))
                .collect();
            let msg = format!(
                "Top 5 proses RAM:\n- {}\nSampah %TEMP%: {:.1} MB ({} file)\nStartup apps terdeteksi: {}",
                top5.join("\n- "),
                snap.temp_junk_mb,
                snap.temp_junk_files,
                snap.startup_apps.len()
            );
            (ExecutedToolAction { tool: name.to_string(), summary: format!("{} proses & {:.1} MB temp", snap.top_processes.len(), snap.temp_junk_mb), ok: true }, msg)
        }
        "set_windows_startup" => {
            let enabled = args["enabled"].as_bool().unwrap_or(true);
            match startup_and_tasks::set_startup_enabled(enabled) {
                Ok(st) => (ExecutedToolAction { tool: name.to_string(), summary: st.message.clone(), ok: true }, st.message),
                Err(e) => (ExecutedToolAction { tool: name.to_string(), summary: e.clone(), ok: false }, e),
            }
        }
        _ => (
            ExecutedToolAction {
                tool: name.to_string(),
                summary: format!("Tool tidak dikenal: {name}"),
                ok: false,
            },
            format!("Tool {name} tidak tersedia."),
        ),
    }
}

/// Instant 0ms natural Bahasa Indonesia system commands (works offline & online before touching LLMs).
fn try_direct_local_command(
    ctx: &AiRuntimeContext,
    user_text: &str,
    settings: &ResolvedAiSettings,
) -> Option<(String, Vec<ExecutedToolAction>)> {
    let trimmed = user_text.trim();
    if trimmed.is_empty() || trimmed.len() > 220 {
        return None;
    }
    let low = trimmed.to_ascii_lowercase();

    // Natural conditional scheduler commands ("kalau baterai 100% biarkan 1 jam lalu pindah ke balanced mode", "ingatkan 30 menit lagi ...")
    if let Some(sched_input) = scheduler::try_parse_natural_schedule_command(trimmed) {
        if let Ok(mut sched) = ctx.scheduler.lock() {
            let task = sched.create(sched_input);
            let act = ExecutedToolAction {
                tool: "create_scheduled_task".to_string(),
                summary: task.title.clone(),
                ok: true,
            };
            return Some((
                format!(
                    "⏰ **Tugas Otomatis Terjadwal!**\n- **Aturan:** {}\n- **Status:** `{}` (dipantau otomatis setiap 15 detik oleh Omni Rust Core)\n- Buka panel **PC → Smart Scheduler** untuk melihat, jeda, atau menghapus.",
                    task.title, task.status
                ),
                vec![act],
            ));
        }
    }

    // Slash commands
    if low == "/status" || low == "/sistem" || low == "/pc" {
        let (act, out) = execute_local_tool(ctx, "get_system_status", &json!({}), settings);
        return Some((format!("### 🖥️ Laporan Sistem Real-Time (Omni Rust Core)\n{out}"), vec![act]));
    }
    if low == "/tips" || low == "/perawatan" {
        let (act, out) = execute_local_tool(ctx, "get_laptop_health", &json!({}), settings);
        return Some((
            format!(
                "### 🛠️ Panduan Perawatan & Kesehatan Laptop\n{out}\n\n**Rekomendasi Thermal:**\n- **Thermal Paste terbaik laptop:** Honeywell PTM7950 (phase-change, tahan pump-out 2–3+ tahun) atau Arctic MX-6 / Noctua NT-H2.\n- **VRM/VRAM:** Thermal Putty Upsiren UTP-8.\n- **Kipas:** Bersihkan tiap 3–6 bulan sambil menahan bilah kipas."
            ),
            vec![act],
        ));
    }
    if low == "/help" {
        return Some((
            "### ⚡ Perintah Cepat Omni Assistant (0 ms Native Rust)\n- `/status` atau *\"berikan laporan sistem\"* — cek suhu EC ASUS, CPU, RAM, baterai & OLED Hz\n- `/ram` atau *\"ringankan RAM\"* — bersihkan Working Set RAM aman\n- `/health` atau `/tips` — laporan kesehatan baterai, SSD & panduan thermal\n- `/jadwal` — lihat daftar tugas otomatis\n- `/otomatis` — kembalikan kontrol kipas/baterai ke otomatis\n- `/clipboard` — baca isi clipboard\n- Contoh aturan pintar: *\"kalau baterai 100% biarkan 1 jam lalu pindah ke balanced mode\"*".to_string(),
            Vec::new(),
        ));
    }
    if low == "/boost" {
        let (act, out) = execute_local_tool(ctx, "boost_pc", &json!({}), settings);
        return Some((format!("**PC Boost Selesai (Sinkron G-Helper & PC Manager)**\n{out}"), vec![act]));
    }
    if low == "/pcmanager" {
        let (act, out) = execute_local_tool(ctx, "open_pc_manager", &json!({}), settings);
        return Some((out, vec![act]));
    }
    if low == "/ram" {
        let (act, out) = execute_local_tool(ctx, "free_memory_safe", &json!({}), settings);
        return Some((format!("**Pembersihan RAM Selesai**\n{out}"), vec![act]));
    }
    if low == "/health" || low == "/kesehatan" {
        let (act, out) = execute_local_tool(ctx, "get_laptop_health", &json!({}), settings);
        return Some((format!("### 🩺 Laporan Kesehatan Laptop\n{out}"), vec![act]));
    }
    if low == "/jadwal" || low == "/tasks" {
        let (act, out) = execute_local_tool(ctx, "list_scheduled_tasks", &json!({}), settings);
        return Some((format!("### ⏰ Smart Scheduler\n{out}"), vec![act]));
    }
    if low == "/otomatis" || low == "/auto-reset" {
        let (act, out) = execute_local_tool(ctx, "restore_auto_control", &json!({"target":"all"}), settings);
        return Some((out, vec![act]));
    }
    if low == "/clipboard" {
        let (act, out) = execute_local_tool(ctx, "read_clipboard", &json!({}), settings);
        return Some((format!("### Isi Clipboard\n```text\n{out}\n```"), vec![act]));
    }
    if low == "/notes" {
        let (act, out) = execute_local_tool(ctx, "list_memory_notes", &json!({}), settings);
        return Some((format!("### Catatan Tersimpan\n{out}"), vec![act]));
    }

    // Leave conceptual questions to the AI
    for q in ["apa ", "apakah ", "kenapa ", "mengapa ", "bagaimana ", "gimana ", "jelaskan ", "bedanya "] {
        if low.starts_with(q) {
            return None;
        }
    }

    // Split Fan / Battery Auto & Manual mode commands (with backward-compatible global commands)
    let mentions_fan = low.contains("kipas") || low.contains("fan");
    let mentions_battery = low.contains("baterai") || low.contains("batre") || low.contains("battery") || low.contains("cas");
    let asks_manual = (low.contains("manual") || low.contains("kunci mode")) && !low.contains("visual");
    let asks_auto = low.contains("otomatis") || low.contains("auto");

    if asks_manual && mentions_fan && !mentions_battery {
        let (act, out) = execute_local_tool(ctx, "set_control_mode", &json!({"target":"fan","mode":"manual"}), settings);
        return Some((format!("Siap! {out}"), vec![act]));
    }
    if asks_auto && mentions_fan && !mentions_battery && !low.contains("refresh") {
        let (act, out) = execute_local_tool(ctx, "set_control_mode", &json!({"target":"fan","mode":"auto"}), settings);
        return Some((format!("Siap! {out}"), vec![act]));
    }
    if asks_manual && mentions_battery && !mentions_fan {
        let (act, out) = execute_local_tool(ctx, "set_control_mode", &json!({"target":"battery","mode":"manual"}), settings);
        return Some((format!("Siap! {out}"), vec![act]));
    }
    if asks_auto && mentions_battery && !mentions_fan && !low.contains("refresh") && !low.contains("saat") && !low.contains("kalau") && !low.contains("jika") {
        let (act, out) = execute_local_tool(ctx, "set_control_mode", &json!({"target":"battery","mode":"auto"}), settings);
        return Some((format!("Siap! {out}"), vec![act]));
    }

    if (low.contains("mode manual") || low.contains("pindah manual") || low.contains("ke manual") || low.contains("jadikan manual"))
        && !low.contains("visual")
    {
        let (act, out) = execute_local_tool(ctx, "set_control_mode", &json!({"target":"all","mode":"manual"}), settings);
        return Some((format!("Siap! {out}"), vec![act]));
    }
    if low.contains("mode otomatis") || low.contains("mode auto") || low.contains("pindah otomatis")
        || ((low.contains("balik") || low.contains("kembali")) && (low.contains("otomatis") || low.contains("auto")))
    {
        let (act, out) = execute_local_tool(ctx, "set_control_mode", &json!({"target":"all","mode":"auto"}), settings);
        return Some((format!("Siap! {out}"), vec![act]));
    }

    // Direct 3-mode Fan commands (Whisper/Silent, Standard/Balanced, Performance/Turbo)
    if (low.contains("kipas") || low.contains("fan"))
        && (low.contains("whisper") || low.contains("silent") || low.contains("senyap") || low.contains("pelan"))
    {
        let (act, out) = execute_local_tool(ctx, "set_fan_mode", &json!({"mode":"whisper"}), settings);
        return Some((format!("Siap! {out}"), vec![act]));
    }
    if (low.contains("kipas") || low.contains("fan"))
        && (low.contains("performance") || low.contains("turbo") || low.contains("kencang") || low.contains("maksimal"))
    {
        let (act, out) = execute_local_tool(ctx, "set_fan_mode", &json!({"mode":"performance"}), settings);
        return Some((format!("Siap! {out}"), vec![act]));
    }
    if (low.contains("kipas") || low.contains("fan"))
        && (low.contains("standard") || low.contains("standar") || low.contains("balanced") || low.contains("normal"))
    {
        let (act, out) = execute_local_tool(ctx, "set_fan_mode", &json!({"mode":"standard"}), settings);
        return Some((format!("Siap! {out}"), vec![act]));
    }

    // Touchpad Lock / Unlock
    if low.contains("touchpad") {
        let disable = low.contains("kunci") || low.contains("lock") || low.contains("mati") || low.contains("nonaktif") || low.contains("off");
        let enable = low.contains("buka") || low.contains("unlock") || low.contains("nyala") || low.contains("aktif") || low.contains("on");
        if disable && !low.contains("unlock") {
            let (act, out) = execute_local_tool(ctx, "set_myasus_control", &json!({"touchpadEnabled": false}), settings);
            return Some((format!("Siap! {out}"), vec![act]));
        } else if enable {
            let (act, out) = execute_local_tool(ctx, "set_myasus_control", &json!({"touchpadEnabled": true}), settings);
            return Some((format!("Siap! {out}"), vec![act]));
        }
    }

    // Fn-Lock
    if low.contains("fn lock") || low.contains("fn-lock") || low.contains("fnlock") || low.contains("tombol fn") || low.contains("function key") {
        let unlock = low.contains("normal") || low.contains("mati") || low.contains("off") || low.contains("nonaktif") || low.contains("buka");
        let (act, out) = execute_local_tool(ctx, "set_myasus_control", &json!({"fnLock": !unlock}), settings);
        return Some((format!("Siap! {out}"), vec![act]));
    }

    // Tru2Life
    if low.contains("tru2life") || low.contains("true2life") {
        let off = low.contains("mati") || low.contains("off") || low.contains("nonaktif");
        let (act, out) = execute_local_tool(ctx, "set_myasus_control", &json!({"tru2lifeEnabled": !off}), settings);
        return Some((format!("Siap! {out}"), vec![act]));
    }

    // Music Dance Mode (0ms direct control & now-playing status)
    if low.contains("mode joget")
        || low.contains("joget")
        || low.contains("dance mode")
        || low.contains("animasi musik")
    {
        let turn_off = low.contains("mati")
            || low.contains("stop")
            || low.contains("berhenti")
            || low.contains("jangan")
            || low.contains("nonaktif")
            || low.contains("off")
            || low.contains("disable");
        let turn_on = low.contains("nyala")
            || low.contains("aktif")
            || low.contains("hidup")
            || low.contains("on")
            || low.contains("enable")
            || low.contains("mulai");

        if turn_off && !turn_on {
            let _ = crate::media_dance::global().set_enabled(false);
            let msg = "Siap! Mode joget musik otomatis dimatikan. Karakter Omni sekarang tetap tenang saat kamu memutar lagu.".to_string();
            return Some((
                msg.clone(),
                vec![ExecutedToolAction {
                    tool: "set_music_dance_enabled".to_string(),
                    summary: "Mode joget musik dimatikan".to_string(),
                    ok: true,
                }],
            ));
        }
        if turn_on {
            let st = crate::media_dance::global().set_enabled(true);
            let extra = if st.playing && !st.title.is_empty() {
                format!(" Sekarang terdeteksi **{}** ({}).", st.title, st.source_app)
            } else {
                String::new()
            };
            return Some((
                format!("Siap! Mode joget musik otomatis aktif 🎵 — karakter akan ikut joget saat kamu memutar lagu di Spotify, YouTube, atau pemutar musik web.{extra}"),
                vec![ExecutedToolAction {
                    tool: "set_music_dance_enabled".to_string(),
                    summary: "Mode joget musik diaktifkan".to_string(),
                    ok: true,
                }],
            ));
        }

        let st = crate::media_dance::global().get_state();
        let status_msg = if !st.enabled {
            "Mode joget musik saat ini **OFF**. Ketik *\"nyalakan mode joget\"* untuk mengaktifkannya."
                .to_string()
        } else if st.dancing && !st.title.is_empty() {
            format!(
                "Mode joget musik **ON** — sedang **{} (~{} BPM)** mengikuti **{}**{} ({}) 🎵",
                st.groove_label,
                st.bpm,
                st.title,
                if st.artist.is_empty() {
                    String::new()
                } else {
                    format!(" — {}", st.artist)
                },
                st.source_app
            )
        } else {
            "Mode joget musik **ON** (siap joget otomatis begitu kamu memutar lagu di Spotify, YouTube, atau pemutar musik lain)."
                .to_string()
        };
        return Some((
            status_msg.clone(),
            vec![ExecutedToolAction {
                tool: "get_media_dance_state".to_string(),
                summary: status_msg,
                ok: true,
            }],
        ));
    }

    if (low.contains("lagu apa") || low.contains("musik apa") || low.contains("now playing"))
        && (low.contains("putar") || low.contains("main") || low.contains("diputar") || low.contains("playing"))
    {
        let st = crate::media_dance::global().get_state();
        if st.playing && !st.title.is_empty() {
            let by = if st.artist.is_empty() {
                String::new()
            } else {
                format!(" oleh **{}**", st.artist)
            };
            let msg = format!(
                "🎵 Sedang diputar: **{}**{by} di **{}**.",
                st.title, st.source_app
            );
            return Some((
                msg.clone(),
                vec![ExecutedToolAction {
                    tool: "get_media_dance_state".to_string(),
                    summary: msg,
                    ok: true,
                }],
            ));
        }
        let msg = "Saat ini belum ada pemutar lagu aktif yang terdeteksi di Windows Media Session."
            .to_string();
        return Some((
            msg.clone(),
            vec![ExecutedToolAction {
                tool: "get_media_dance_state".to_string(),
                summary: msg,
                ok: true,
            }],
        ));
    }

    // Target Mode
    if low.contains("target mode") || low.contains("targetmode") {
        let off = low.contains("mati") || low.contains("off") || low.contains("nonaktif");
        let (act, out) = execute_local_tool(ctx, "set_myasus_control", &json!({"targetModeEnabled": !off}), settings);
        return Some((format!("Siap! {out}"), vec![act]));
    }

    // OLED Care: Pixel Refresh / Taskbar Autohide / Taskbar Transparency
    if low.contains("pixel refresh") {
        let off = low.contains("mati") || low.contains("off") || low.contains("nonaktif");
        let (act, out) = execute_local_tool(ctx, "set_myasus_control", &json!({"oledPixelRefresh": !off}), settings);
        return Some((format!("Siap! {out}"), vec![act]));
    }
    if low.contains("taskbar") && (low.contains("sembunyi") || low.contains("hide") || low.contains("tampil") || low.contains("muncul")) {
        let show = low.contains("tampil") || low.contains("muncul") || low.contains("jangan") || low.contains("off") || low.contains("mati");
        let (act, out) = execute_local_tool(ctx, "set_myasus_control", &json!({"oledTaskbarAutohide": !show}), settings);
        return Some((format!("Siap! {out}"), vec![act]));
    }
    if low.contains("taskbar") && (low.contains("transparan") || low.contains("transparency")) {
        let off = low.contains("mati") || low.contains("off") || low.contains("nonaktif");
        let (act, out) = execute_local_tool(ctx, "set_myasus_control", &json!({"oledTaskbarTransparency": !off}), settings);
        return Some((format!("Siap! {out}"), vec![act]));
    }

    // AI Studio Camera effects
    if (low.contains("kamera") || low.contains("camera") || low.contains("aisense") || low.contains("ai studio"))
        && (low.contains("blur") || low.contains("lighting") || low.contains("cahaya") || low.contains("tracking") || low.contains("motion"))
    {
        let mode = if low.contains("blur") {
            "blur"
        } else if low.contains("lighting") || low.contains("cahaya") {
            "lighting"
        } else {
            "motion_tracking"
        };
        let (act, out) = execute_local_tool(ctx, "set_myasus_control", &json!({"aiCameraMode": mode}), settings);
        return Some((format!("Siap! {out}"), vec![act]));
    }

    let is_complex_creative_task = low.contains("buat")
        || low.contains("edit")
        || low.contains("potong")
        || low.contains("trim")
        || low.contains("export")
        || low.contains("desain")
        || low.contains("design")
        || low.contains("judul")
        || low.contains("caption")
        || low.contains("frame")
        || low.contains("proyek")
        || low.contains("project")
        || low.contains("simpan");

    if !is_complex_creative_task
        && (low.contains("buka") || low.contains("open") || low.contains("jalankan"))
        && (low.contains("concat") || low.contains("capcut"))
    {
        let (act, out) = execute_local_tool(ctx, "open_custom_tool", &json!({"tool": "concat"}), settings);
        return Some((out, vec![act]));
    }
    if !is_complex_creative_task
        && (low.contains("buka") || low.contains("open") || low.contains("jalankan"))
        && low.contains("figcraft")
    {
        let (act, out) = execute_local_tool(ctx, "open_custom_tool", &json!({"tool": "figcraft"}), settings);
        return Some((out, vec![act]));
    }
    if (low.contains("buka") || low.contains("open")) && (low.contains("pc manager") || low.contains("pcmanager")) {
        let (act, out) = execute_local_tool(ctx, "open_pc_manager", &json!({}), settings);
        return Some((out, vec![act]));
    }
    if (low.contains("buka") || low.contains("open") || low.contains("jalankan")) && low.contains("yogurt") {
        let (act, out) = execute_local_tool(ctx, "open_custom_tool", &json!({"tool": "yogurt"}), settings);
        return Some((out, vec![act]));
    }
    if low.contains("live wallpaper") || low.contains("livewallpaper") || (low.contains("wallpaper") && (low.contains("buka") || low.contains("open") || low.contains("pause") || low.contains("resume") || low.contains("mute") || low.contains("stop") || low.contains("matikan"))) {
        let sub = if low.contains("matikan") || low.contains("stop") || low.contains("tutup") || low.contains("quit") {
            Some("stop")
        } else if low.contains("pause") || low.contains("jeda") || low.contains("resume") || low.contains("lanjut") {
            Some("pause")
        } else if low.contains("mute") || low.contains("unmute") || low.contains("bisu") {
            Some("mute")
        } else if low.contains("reload") {
            Some("reload")
        } else if low.contains("daemon") {
            Some("daemon")
        } else {
            None
        };
        let args = match sub {
            Some(s) => json!({"tool": "live_wallpaper", "filePath": s}),
            None => json!({"tool": "live_wallpaper"}),
        };
        let (act, out) = execute_local_tool(ctx, "open_custom_tool", &args, settings);
        return Some((out, vec![act]));
    }
    if (low.contains("buka") || low.contains("open") || low.contains("jalankan")) && (low.contains("system informer") || low.contains("sysinformer")) {
        let (act, out) = execute_local_tool(ctx, "open_custom_tool", &json!({"tool": "system_informer"}), settings);
        return Some((out, vec![act]));
    }
    if (low.contains("buka") || low.contains("open") || low.contains("cek")) && (low.contains("crystaldisk") || low.contains("diskinfo") || low.contains("smart ssd")) {
        let (act, out) = execute_local_tool(ctx, "open_custom_tool", &json!({"tool": "crystaldiskinfo"}), settings);
        return Some((out, vec![act]));
    }
    if (low.contains("buka") || low.contains("open") || low.contains("jalankan")) && low.contains("yazi") && !low.contains("folder") && !low.contains(":\\") {
        let (act, out) = execute_local_tool(ctx, "open_custom_tool", &json!({"tool": "yazi"}), settings);
        return Some((out, vec![act]));
    }
    if (low.contains("buka") || low.contains("open") || low.contains("jalankan")) && (low.contains("bottom") || low.contains(" btm") || low == "btm") {
        let (act, out) = execute_local_tool(ctx, "open_custom_tool", &json!({"tool": "bottom"}), settings);
        return Some((out, vec![act]));
    }
    if (low.contains("buka") || low.contains("open") || low.contains("jalankan")) && low.contains("rclone") {
        let (act, out) = execute_local_tool(ctx, "open_custom_tool", &json!({"tool": "rclone"}), settings);
        return Some((out, vec![act]));
    }
    if low.contains("boost pc") || low.contains("pc boost") || low.contains("boost laptop") || low.contains("boost ram") || low == "boost" {
        let (act, out) = execute_local_tool(ctx, "boost_pc", &json!({}), settings);
        return Some((format!("Siap! {out}"), vec![act]));
    }
    if (low.contains("mute") || low.contains("matikan") || low.contains("bisukan") || low.contains("unmute") || low.contains("nyalakan") || low.contains("aktifkan"))
        && (low.contains("mic") || low.contains("mikrofon"))
    {
        let mute = !(low.contains("unmute") || low.contains("nyalakan") || low.contains("aktifkan") || low.contains("buka"));
        let (act, out) = execute_local_tool(ctx, "set_myasus_control", &json!({"micMuted": mute}), settings);
        return Some((format!("Siap! {out}"), vec![act]));
    }
    if (low.contains("mute") || low.contains("matikan") || low.contains("bisukan") || low.contains("unmute") || low.contains("nyalakan") || low.contains("aktifkan"))
        && (low.contains("speaker") || low.contains("suara"))
    {
        let mute = !(low.contains("unmute") || low.contains("nyalakan") || low.contains("aktifkan") || low.contains("buka"));
        let (act, out) = execute_local_tool(ctx, "set_myasus_control", &json!({"speakerMuted": mute}), settings);
        return Some((format!("Siap! {out}"), vec![act]));
    }
    if (low.contains("buka") || low.contains("open")) && low.contains("myasus") {
        let (act, out) = execute_local_tool(ctx, "open_myasus", &json!({}), settings);
        return Some((out, vec![act]));
    }
    if low.contains("ringankan ram") || low.contains("bersihkan ram") || low.contains("bersihin ram") {
        let (act, out) = execute_local_tool(ctx, "free_memory_safe", &json!({}), settings);
        return Some((format!("Siap! {out}"), vec![act]));
    }
    if (low.contains("60 hz") || low.contains("60hz")) && (low.contains("layar") || low.contains("refresh") || low.contains("ubah") || low.contains("ganti") || low.contains("pindah")) {
        let (act, out) = execute_local_tool(ctx, "set_display_refresh_rate", &json!({"hz":60}), settings);
        return Some((format!("Siap! {out}"), vec![act]));
    }
    if (low.contains("120 hz") || low.contains("120hz")) && (low.contains("layar") || low.contains("refresh") || low.contains("ubah") || low.contains("ganti") || low.contains("pindah")) {
        let (act, out) = execute_local_tool(ctx, "set_display_refresh_rate", &json!({"hz":120}), settings);
        return Some((format!("Siap! {out}"), vec![act]));
    }
    if (low.contains("sinkron") || low.contains("sync")) && (low.contains("ghelper") || low.contains("g-helper")) {
        let (act, out) = execute_local_tool(ctx, "sync_ghelper", &json!({}), settings);
        return Some((out, vec![act]));
    }
    if (low.contains("buka") || low.contains("jalankan") || low.contains("nyalakan")) && (low.contains("ai studio") || low.contains("kamera studio") || low.contains("ai camera")) {
        let (act, out) = execute_local_tool(ctx, "open_ai_studio_camera", &json!({}), settings);
        return Some((out, vec![act]));
    }
    if (low.contains("buka") || low.contains("open")) && (low.contains("ghelper") || low.contains("g-helper")) {
        let (act, out) = execute_local_tool(ctx, "open_ghelper", &json!({}), settings);
        return Some((out, vec![act]));
    }
    if low.contains("awake") || low.contains("jangan sleep") || low.contains("cegah sleep") {
        let enabled = !(low.contains("mati") || low.contains("off") || low.contains("nonaktif"));
        let (act, out) = execute_local_tool(ctx, "set_awake_mode", &json!({"enabled": enabled}), settings);
        return Some((out, vec![act]));
    }
    if low.contains("laporan sistem")
        || low.contains("status sistem")
        || low.contains("status pc")
        || low.contains("status laptop")
        || low.contains("cek sistem")
        || low.contains("cek status")
        || low.contains("cek suhu")
    {
        let (act, out) = execute_local_tool(ctx, "get_system_status", &json!({}), settings);
        return Some((format!("### 🖥️ Laporan Sistem Real-Time\n{out}"), vec![act]));
    }
    if low.contains("cek kesehatan laptop") || low.contains("kesehatan baterai") || low.contains("laporan kesehatan") {
        let (act, out) = execute_local_tool(ctx, "get_laptop_health", &json!({}), settings);
        return Some((format!("### 🩺 Kesehatan Laptop\n{out}"), vec![act]));
    }

    None
}

/* ============================================================================
 * 7-Provider HTTP/HTTPS Implementations (Windows Native-TLS Schannel)
 * ============================================================================ */

fn call_openai_compatible(
    provider: &str,
    url: &str,
    api_key: &str,
    model: &str,
    system_prompt: &str,
    messages: &[ChatMessageIn],
    image_b64: Option<&str>,
    timeout_secs: u64,
) -> Result<String, ProviderErr> {
    let mut api_msgs = vec![json!({ "role": "system", "content": system_prompt })];
    for (idx, m) in messages.iter().enumerate() {
        let is_last = idx + 1 == messages.len();
        if is_last && m.role == "user" {
            if let Some(b64) = image_b64 {
                api_msgs.push(json!({
                    "role": "user",
                    "content": [
                        { "type": "text", "text": m.content },
                        { "type": "image_url", "image_url": { "url": format!("data:image/jpeg;base64,{b64}") } }
                    ]
                }));
                continue;
            }
        }
        api_msgs.push(json!({ "role": m.role, "content": m.content }));
    }

    let body = json!({
        "model": model,
        "messages": api_msgs,
        "temperature": 0.35
    });

    let mut req = ureq::post(url)
        .set("Authorization", &format!("Bearer {api_key}"))
        .set("Content-Type", "application/json")
        .timeout(Duration::from_secs(timeout_secs));
    if provider == "openrouter" {
        req = req
            .set("HTTP-Referer", "https://github.com/Nurdiansyah-Pratama/Omni-Assistant-AI-managemen-PC")
            .set("X-Title", "Omni Assistant Rust");
    }

    let resp = req
        .send_json(body)
        .map_err(|e| classify_ureq_error(provider, e))?;
    let json: Value = resp
        .into_json()
        .map_err(|e| ProviderErr::new("request_failed", format!("{provider}: JSON tidak valid ({e})"), true))?;

    json["choices"][0]["message"]["content"]
        .as_str()
        .map(|s| strip_think_tags(s))
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ProviderErr::new("request_failed", format!("{provider}: Respon kosong."), true))
}

fn call_gemini(
    api_key: &str,
    model: &str,
    system_prompt: &str,
    messages: &[ChatMessageIn],
    image_b64: Option<&str>,
    timeout_secs: u64,
) -> Result<(String, String), ProviderErr> {
    let mut candidates = vec![model.to_string()];
    for fb in ["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.0-flash"] {
        if !candidates.iter().any(|m| m == fb) {
            candidates.push(fb.to_string());
        }
    }

    let mut contents = Vec::new();
    for (idx, m) in messages.iter().enumerate() {
        let role = if m.role == "assistant" { "model" } else { "user" };
        let mut parts = vec![json!({ "text": m.content })];
        if idx + 1 == messages.len() && role == "user" {
            if let Some(b64) = image_b64 {
                parts.push(json!({
                    "inline_data": {
                        "mime_type": "image/jpeg",
                        "data": b64
                    }
                }));
            }
        }
        contents.push(json!({ "role": role, "parts": parts }));
    }

    let mut last_err = ProviderErr::new("request_failed", "Gemini gagal merespon.", true);
    for candidate_model in candidates {
        let url = format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{candidate_model}:generateContent"
        );
        let body = json!({
            "system_instruction": { "parts": [{ "text": system_prompt }] },
            "contents": contents,
            "generationConfig": { "temperature": 0.35 }
        });

        match ureq::post(&url)
            .set("x-goog-api-key", api_key)
            .set("Content-Type", "application/json")
            .timeout(Duration::from_secs(timeout_secs))
            .send_json(body)
        {
            Ok(resp) => {
                let json: Value = resp.into_json().map_err(|e| {
                    ProviderErr::new("request_failed", format!("Gemini JSON tidak valid: {e}"), true)
                })?;
                if let Some(text) = json["candidates"][0]["content"]["parts"][0]["text"]
                    .as_str()
                    .map(strip_think_tags)
                    .filter(|s| !s.is_empty())
                {
                    return Ok((text, candidate_model));
                }
                last_err = ProviderErr::new("request_failed", "Gemini mengembalikan teks kosong.", true);
            }
            Err(e) => {
                let pe = classify_ureq_error("gemini", e);
                if !pe.retryable {
                    return Err(pe);
                }
                last_err = pe;
            }
        }
    }
    Err(last_err)
}

fn call_anthropic(
    api_key: &str,
    model: &str,
    system_prompt: &str,
    messages: &[ChatMessageIn],
    image_b64: Option<&str>,
    timeout_secs: u64,
) -> Result<String, ProviderErr> {
    let mut api_msgs = Vec::new();
    for (idx, m) in messages.iter().enumerate() {
        let is_last = idx + 1 == messages.len();
        if is_last && m.role == "user" {
            if let Some(b64) = image_b64 {
                api_msgs.push(json!({
                    "role": "user",
                    "content": [
                        {
                            "type": "image",
                            "source": { "type": "base64", "media_type": "image/jpeg", "data": b64 }
                        },
                        { "type": "text", "text": m.content }
                    ]
                }));
                continue;
            }
        }
        api_msgs.push(json!({ "role": m.role, "content": m.content }));
    }

    let body = json!({
        "model": model,
        "max_tokens": 2048,
        "system": system_prompt,
        "messages": api_msgs
    });

    let resp = ureq::post("https://api.anthropic.com/v1/messages")
        .set("x-api-key", api_key)
        .set("anthropic-version", "2023-06-01")
        .set("Content-Type", "application/json")
        .timeout(Duration::from_secs(timeout_secs))
        .send_json(body)
        .map_err(|e| classify_ureq_error("anthropic", e))?;

    let json: Value = resp
        .into_json()
        .map_err(|e| ProviderErr::new("request_failed", format!("Anthropic JSON invalid: {e}"), true))?;
    json["content"][0]["text"]
        .as_str()
        .map(strip_think_tags)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ProviderErr::new("request_failed", "Anthropic mengembalikan teks kosong.", true))
}

fn call_ollama(
    base_url: &str,
    model: &str,
    system_prompt: &str,
    messages: &[ChatMessageIn],
    image_b64: Option<&str>,
    stream_ctx: Option<(&Option<tauri::AppHandle>, &str, &Arc<AtomicBool>)>,
) -> Result<String, ProviderErr> {
    let base = base_url.trim().trim_end_matches('/');
    // Auto-wake local Ollama if installed on localhost and currently asleep
    if (base.contains("127.0.0.1") || base.contains("localhost"))
        && ai_settings::fetch_live_ollama_tags(base).is_none()
    {
        let _ = ai_settings::start_ollama_service(Some(base));
    }

    let is_thinking_model = {
        let low = model.to_ascii_lowercase();
        low.contains("qwen3") || low.contains("deepseek-r1") || low.contains("qwq")
    };

    let url = format!("{base}/api/chat");
    let mut api_msgs = vec![json!({ "role": "system", "content": system_prompt })];
    for (idx, m) in messages.iter().enumerate() {
        let mut msg = json!({ "role": m.role, "content": m.content });
        if idx + 1 == messages.len() && m.role == "user" {
            if let Some(b64) = image_b64 {
                msg["images"] = json!([b64]);
            }
        }
        api_msgs.push(msg);
    }

    let do_stream = stream_ctx.is_some();
    let mut body = json!({
        "model": model,
        "stream": do_stream,
        "keep_alive": "2m",
        "options": {
            "temperature": 0.25,
            "num_ctx": 4096,
            "num_predict": 768
        },
        "messages": api_msgs
    });
    // Disable verbose chain-of-thought on local CPU models (qwen3/qwen3.5) for 3-5x faster & cooler responses
    if is_thinking_model {
        body["think"] = json!(false);
    }

    let resp = ureq::post(&url)
        .timeout(Duration::from_secs(180))
        .send_json(body)
        .map_err(|e| classify_ureq_error("ollama", e))?;

    if !do_stream {
        let json: Value = resp
            .into_json()
            .map_err(|e| ProviderErr::new("request_failed", format!("Ollama JSON invalid: {e}"), true))?;
        return json["message"]["content"]
            .as_str()
            .map(strip_think_tags)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| ProviderErr::new("request_failed", "Ollama tidak mengembalikan teks.", true));
    }

    let (app, req_id, abort) = stream_ctx.unwrap();
    let reader = BufReader::new(resp.into_reader());
    let mut full = String::new();
    let mut notified_thinking = false;
    let mut in_inline_think = false;

    for line_res in reader.lines() {
        if abort.load(Ordering::Relaxed) {
            return Err(ProviderErr::new("aborted", "Permintaan dihentikan oleh pengguna.", false));
        }
        let Ok(line) = line_res else {
            break;
        };
        if line.trim().is_empty() {
            continue;
        }
        if let Ok(chunk) = serde_json::from_str::<Value>(&line) {
            if !notified_thinking {
                if let Some(th) = chunk["message"]["thinking"].as_str() {
                    if !th.is_empty() {
                        notified_thinking = true;
                        emit_stream(
                            app,
                            ChatStreamEventOut {
                                request_id: req_id.to_string(),
                                event_type: "status".to_string(),
                                delta: None,
                                status: Some(format!("Ollama ({model}) sedang berpikir (CPU lokal)...")),
                                action: None,
                            },
                        );
                    }
                }
            }
            if let Some(delta) = chunk["message"]["content"].as_str() {
                if !delta.is_empty() {
                    full.push_str(delta);
                    if delta.contains("<think>") {
                        in_inline_think = true;
                    }
                    // Only emit live delta to UI if not inside <think> or building an internal <omni_tool> tag
                    if !in_inline_think && !full.trim_start().starts_with("<omni_tool") {
                        emit_stream(
                            app,
                            ChatStreamEventOut {
                                request_id: req_id.to_string(),
                                event_type: "delta".to_string(),
                                delta: Some(delta.to_string()),
                                status: None,
                                action: None,
                            },
                        );
                    } else if delta.contains("</think>") {
                        in_inline_think = false;
                        if let Some((_, after)) = delta.split_once("</think>") {
                            if !after.is_empty() && !full.trim_start().starts_with("<omni_tool") {
                                emit_stream(
                                    app,
                                    ChatStreamEventOut {
                                        request_id: req_id.to_string(),
                                        event_type: "delta".to_string(),
                                        delta: Some(after.to_string()),
                                        status: None,
                                        action: None,
                                    },
                                );
                            }
                        }
                    }
                }
            }
            if chunk["done"].as_bool() == Some(true) {
                break;
            }
        }
    }

    let cleaned = strip_think_tags(&full);
    if cleaned.is_empty() {
        Err(ProviderErr::new("request_failed", "Ollama mengembalikan respon kosong.", true))
    } else {
        Ok(cleaned)
    }
}

fn call_single_provider(
    provider: &str,
    settings: &ResolvedAiSettings,
    system_prompt: &str,
    messages: &[ChatMessageIn],
    image_b64: Option<&str>,
    stream_ctx: Option<(&Option<tauri::AppHandle>, &str, &Arc<AtomicBool>)>,
) -> Result<(String, String), ProviderErr> {
    let model = settings.model_for(provider).to_string();
    match provider {
        "gemini" => {
            let key = settings
                .api_key_for("gemini")
                .ok_or_else(|| ProviderErr::new("missing_api_key", "API Key Gemini belum diisi.", false))?;
            call_gemini(key, &model, system_prompt, messages, image_b64, 30)
        }
        "openai" => {
            let key = settings
                .api_key_for("openai")
                .ok_or_else(|| ProviderErr::new("missing_api_key", "API Key OpenAI belum diisi.", false))?;
            let text = call_openai_compatible(
                "openai",
                "https://api.openai.com/v1/chat/completions",
                key,
                &model,
                system_prompt,
                messages,
                image_b64,
                35,
            )?;
            Ok((text, model))
        }
        "anthropic" => {
            let key = settings
                .api_key_for("anthropic")
                .ok_or_else(|| ProviderErr::new("missing_api_key", "API Key Anthropic belum diisi.", false))?;
            let text = call_anthropic(key, &model, system_prompt, messages, image_b64, 35)?;
            Ok((text, model))
        }
        "groq" => {
            let key = settings
                .api_key_for("groq")
                .ok_or_else(|| ProviderErr::new("missing_api_key", "API Key Groq belum diisi.", false))?;
            let text = call_openai_compatible(
                "groq",
                "https://api.groq.com/openai/v1/chat/completions",
                key,
                &model,
                system_prompt,
                messages,
                image_b64,
                25,
            )?;
            Ok((text, model))
        }
        "openrouter" => {
            let key = settings
                .api_key_for("openrouter")
                .ok_or_else(|| ProviderErr::new("missing_api_key", "API Key OpenRouter belum diisi.", false))?;
            let text = call_openai_compatible(
                "openrouter",
                "https://openrouter.ai/api/v1/chat/completions",
                key,
                &model,
                system_prompt,
                messages,
                image_b64,
                35,
            )?;
            Ok((text, model))
        }
        "huggingface" => {
            let key = settings
                .api_key_for("huggingface")
                .ok_or_else(|| ProviderErr::new("missing_api_key", "API Key HuggingFace belum diisi.", false))?;
            let text = call_openai_compatible(
                "huggingface",
                "https://router.huggingface.co/v1/chat/completions",
                key,
                &model,
                system_prompt,
                messages,
                None,
                35,
            )?;
            Ok((text, model))
        }
        "ollama" => {
            let text = call_ollama(
                &settings.prefs.ollama_base_url,
                &model,
                system_prompt,
                messages,
                image_b64,
                stream_ctx,
            )?;
            Ok((text, model))
        }
        _ => Err(ProviderErr::new("request_failed", format!("Provider tidak dikenal: {provider}"), false)),
    }
}

fn candidate_provider_order(settings: &ResolvedAiSettings, vision_only: bool) -> Vec<String> {
    let pref = settings.prefs.provider.as_str();
    let pool: &[&str] = if vision_only {
        &["gemini", "openai", "anthropic", "openrouter", "ollama"]
    } else {
        &["gemini", "groq", "openrouter", "openai", "anthropic", "huggingface", "ollama"]
    };

    let mut order = Vec::new();
    if pref != "auto" && pool.contains(&pref) {
        if pref == "ollama" || settings.api_key_for(pref).is_some() {
            order.push(pref.to_string());
        }
    }
    for &p in pool {
        if order.iter().any(|x| x == p) {
            continue;
        }
        if p == "ollama" {
            if settings.prefs.ollama_enabled {
                order.push("ollama".to_string());
            }
        } else if settings.api_key_for(p).is_some() {
            order.push(p.to_string());
        }
    }
    order
}

/// Main Chat entry point returning exact `ChatResponse` schema expected by React `ChatPanel`.
pub fn handle_ai_chat(
    app: Option<tauri::AppHandle>,
    ctx: &AiRuntimeContext,
    abort: &Arc<AtomicBool>,
    req: ChatRequestIn,
) -> Value {
    let engine = &ctx.engine;
    abort.store(false, Ordering::Relaxed);
    let t0 = Instant::now();
    let req_id = req
        .request_id
        .unwrap_or_else(|| chrono::Utc::now().timestamp_millis().to_string());
    let mode = req.mode.as_deref().unwrap_or("general");

    let valid_msgs: Vec<ChatMessageIn> = req
        .messages
        .into_iter()
        .filter(|m| (m.role == "user" || m.role == "assistant") && !m.content.trim().is_empty())
        .collect();
    if valid_msgs.is_empty() {
        return json!({
            "ok": false,
            "error": { "code": "invalid_messages", "message": "Pesan tidak boleh kosong." }
        });
    }

    let last_user_text = valid_msgs
        .iter()
        .rev()
        .find(|m| m.role == "user")
        .map(|m| m.content.clone())
        .unwrap_or_default();

    let resolved = ai_settings::load_resolved_settings();

    // 1. Zero-latency native Rust direct commands (fan, battery, 60/120 Hz, RAM, G-Helper, AI Camera, Awake, Scheduler, Laptop Health)
    if let Some((direct_reply, actions)) = try_direct_local_command(ctx, &last_user_text, &resolved) {
        for act in &actions {
            emit_stream(
                &app,
                ChatStreamEventOut {
                    request_id: req_id.clone(),
                    event_type: "tool".to_string(),
                    delta: None,
                    status: None,
                    action: Some(act.clone()),
                },
            );
        }
        return json!({
            "ok": true,
            "message": direct_reply,
            "provider": "local",
            "model": "omni-rust-core",
            "latencyMs": t0.elapsed().as_millis() as u64,
            "toolActions": actions
        });
    }

    // 2. Route across configured providers (Cloud + Local Ollama fallback!)
    let candidates = candidate_provider_order(&resolved, false);
    if candidates.is_empty() {
        return json!({
            "ok": false,
            "error": {
                "code": "missing_api_key",
                "message": "Belum ada API Key Cloud dan Ollama lokal belum aktif. Buka pengaturan AI untuk mengisi API Key atau aktifkan Ollama lokal."
            }
        });
    }

    let live_ctx = if resolved.prefs.context_aware_chat {
        build_live_context(engine)
    } else {
        String::new()
    };

    let mut last_error_msg = String::from("Semua provider AI gagal dihubungi.");
    let mut last_error_code = String::from("request_failed");
    let mut tool_actions: Vec<ExecutedToolAction> = Vec::new();

    for (idx, provider) in candidates.iter().enumerate() {
        if abort.load(Ordering::Relaxed) {
            return json!({
                "ok": false,
                "error": { "code": "aborted", "message": "Permintaan dihentikan." }
            });
        }

        // Auto-wake local Ollama if it is the last/only candidate and installed locally
        if provider == "ollama"
            && ai_settings::fetch_live_ollama_tags(&resolved.prefs.ollama_base_url).is_none()
        {
            let is_last = idx + 1 == candidates.len();
            if is_last && ai_settings::find_ollama_binary().is_some() {
                emit_stream(
                    &app,
                    ChatStreamEventOut {
                        request_id: req_id.clone(),
                        event_type: "status".to_string(),
                        delta: None,
                        status: Some("Menyalakan server Ollama lokal otomatis...".to_string()),
                        action: None,
                    },
                );
                let woke = ai_settings::start_ollama_service(Some(&resolved.prefs.ollama_base_url));
                if !woke.running {
                    last_error_msg = "Ollama lokal gagal dinyalakan di port 11434.".to_string();
                    continue;
                }
            } else {
                last_error_msg = "Ollama lokal belum berjalan di port 11434.".to_string();
                continue;
            }
        }

        let enable_tools = resolved.prefs.agentic_tools_enabled
            && (provider != "ollama" || should_attach_tools_for_ollama(&last_user_text));
        let sys_prompt = build_system_prompt(
            provider,
            mode,
            req.focus.as_deref(),
            &live_ctx,
            enable_tools,
        );

        emit_stream(
            &app,
            ChatStreamEventOut {
                request_id: req_id.clone(),
                event_type: "status".to_string(),
                delta: None,
                status: Some(format!("Menghubungi {} ({})...", provider, resolved.model_for(provider))),
                action: None,
            },
        );

        let mut convo = valid_msgs.clone();
        let stream_arg = if provider == "ollama" {
            Some((&app, req_id.as_str(), abort))
        } else {
            None
        };

        match call_single_provider(provider, &resolved, &sys_prompt, &convo, None, stream_arg) {
            Ok((mut reply_text, used_model)) => {
                // Up to 8 chained agentic tool turns so Omni can operate Concat/FigCraft/rclone multi-step!
                if enable_tools {
                    for _step in 0..8 {
                        let Some((tool_name, tool_args)) = extract_tool_call(&reply_text) else {
                            break;
                        };
                        emit_stream(
                            &app,
                            ChatStreamEventOut {
                                request_id: req_id.clone(),
                                event_type: "status".to_string(),
                                delta: None,
                                status: Some(format!("Menjalankan tool native: {tool_name}...")),
                                action: None,
                            },
                        );
                        let (act, tool_out) = execute_local_tool(ctx, &tool_name, &tool_args, &resolved);
                        emit_stream(
                            &app,
                            ChatStreamEventOut {
                                request_id: req_id.clone(),
                                event_type: "tool".to_string(),
                                delta: None,
                                status: None,
                                action: Some(act.clone()),
                            },
                        );
                        tool_actions.push(act);

                        convo.push(ChatMessageIn {
                            role: "assistant".to_string(),
                            content: reply_text.clone(),
                        });
                        convo.push(ChatMessageIn {
                            role: "user".to_string(),
                            content: format!(
                                "Hasil tool {tool_name}:\n{tool_out}\n\nJika permintaan user masih memerlukan langkah lanjutan (misalnya memanggil tool Concat/FigCraft/rclone berikutnya, menyimpan/export, atau membuka aplikasinya), balas HANYA dengan satu blok <omni_tool> berikutnya. Jika semua langkah sudah selesai, ringkas hasilnya secara jelas untuk user dalam Bahasa Indonesia."
                            ),
                        });

                        match call_single_provider(provider, &resolved, &sys_prompt, &convo, None, None) {
                            Ok((next_text, _)) => reply_text = next_text,
                            Err(_) => {
                                reply_text = tool_out;
                                break;
                            }
                        }
                    }
                }

                let final_msg = strip_tool_blocks(&reply_text);
                let latency_ms = t0.elapsed().as_millis() as u64;
                ai_settings::update_provider_status(
                    provider,
                    ProviderConnectionStatus {
                        status: "connected".to_string(),
                        message: format!("Terhubung ({used_model})"),
                        latency_ms: Some(latency_ms),
                        tested_at: Some(chrono::Utc::now().to_rfc3339()),
                    },
                );

                return json!({
                    "ok": true,
                    "message": final_msg,
                    "provider": provider,
                    "model": used_model,
                    "latencyMs": latency_ms,
                    "fallbackUsed": idx > 0,
                    "toolActions": tool_actions
                });
            }
            Err(pe) => {
                last_error_code = pe.status_code.clone();
                last_error_msg = pe.message.clone();
                if pe.status_code == "aborted" {
                    return json!({
                        "ok": false,
                        "error": { "code": "aborted", "message": pe.message }
                    });
                }
            }
        }
    }

    json!({
        "ok": false,
        "error": { "code": last_error_code, "message": last_error_msg }
    })
}

pub fn analyze_screen_with_settings(
    settings: &ResolvedAiSettings,
    mode: &str,
    user_prompt: Option<&str>,
) -> Result<ScreenAnalysisOut, String> {
    let cap = vision_capture::capture_primary_screen_jpeg_b64()?;
    let candidates = candidate_provider_order(settings, true);
    if candidates.is_empty() {
        return Err(
            "Analisis layar membutuhkan API Key Vision (Gemini / OpenAI / Anthropic / OpenRouter) atau model Vision Ollama."
                .to_string(),
        );
    }

    let prompt = match user_prompt.map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) => p.to_string(),
        None => match mode {
            "coding" => "Analisis screenshot layar coding ini: identifikasi error, masalah struktur, atau langkah perbaikan tercepat.".to_string(),
            "design" => "Analisis UI/UX screenshot layar ini: berikan masukan singkat soal kontras, hierarki visual, dan tata letak.".to_string(),
            _ => "Ringkas isi utama layar saat ini dan berikan 2-3 saran praktis yang relevan.".to_string(),
        },
    };

    let sys = build_system_prompt("vision", mode, None, "", false);
    let msgs = vec![ChatMessageIn {
        role: "user".to_string(),
        content: prompt,
    }];

    let mut last_err = "Gagal menganalisis layar.".to_string();
    for provider in candidates {
        if provider == "ollama"
            && ai_settings::fetch_live_ollama_tags(&settings.prefs.ollama_base_url).is_none()
        {
            continue;
        }
        match call_single_provider(
            &provider,
            settings,
            &sys,
            &msgs,
            Some(&cap.jpeg_base64),
            None,
        ) {
            Ok((text, _)) => {
                return Ok(ScreenAnalysisOut {
                    captured_at: chrono::Utc::now().to_rfc3339(),
                    display_name: "Primary Display (Win32 GDI)".to_string(),
                    width: cap.width,
                    height: cap.height,
                    provider,
                    analysis: text,
                });
            }
            Err(pe) => last_err = pe.message,
        }
    }

    Err(last_err)
}

pub fn test_ai_provider(provider: &str) -> (ai_settings::PublicVisionSettings, ProviderTestResult) {
    let t0 = Instant::now();
    let resolved = ai_settings::load_resolved_settings();
    let tested_at = chrono::Utc::now().to_rfc3339();

    if provider == "ollama" {
        let st = ai_settings::detect_ollama_status(Some(&resolved.prefs.ollama_base_url));
        let latency = t0.elapsed().as_millis() as u64;
        let res = if st.running {
            ProviderTestResult {
                provider: "ollama".to_string(),
                ok: true,
                status: "connected".to_string(),
                message: format!(
                    "Ollama lokal aktif ({} model terdeteksi: {}).",
                    st.models.len(),
                    st.models.first().map(String::as_str).unwrap_or(&resolved.prefs.ollama_model)
                ),
                latency_ms: Some(latency),
                tested_at: tested_at.clone(),
                resolved_model: st.recommended_model.or_else(|| Some(resolved.prefs.ollama_model.clone())),
            }
        } else {
            ProviderTestResult {
                provider: "ollama".to_string(),
                ok: false,
                status: "request_failed".to_string(),
                message: "Ollama lokal belum berjalan di port 11434.".to_string(),
                latency_ms: Some(latency),
                tested_at: tested_at.clone(),
                resolved_model: None,
            }
        };
        ai_settings::update_provider_status(
            "ollama",
            ProviderConnectionStatus {
                status: if res.ok { "connected" } else { "offline" }.to_string(),
                message: res.message.clone(),
                latency_ms: res.latency_ms,
                tested_at: Some(tested_at),
            },
        );
        return (ai_settings::get_public_vision_settings(), res);
    }

    if resolved.api_key_for(provider).is_none() {
        let res = ProviderTestResult {
            provider: provider.to_string(),
            ok: false,
            status: "missing_api_key".to_string(),
            message: format!("API Key {provider} belum diisi."),
            latency_ms: None,
            tested_at: tested_at.clone(),
            resolved_model: None,
        };
        ai_settings::update_provider_status(
            provider,
            ProviderConnectionStatus {
                status: "offline".to_string(),
                message: res.message.clone(),
                latency_ms: None,
                tested_at: Some(tested_at),
            },
        );
        return (ai_settings::get_public_vision_settings(), res);
    }

    let ping_msg = vec![ChatMessageIn {
        role: "user".to_string(),
        content: "Balas satu kata: OK".to_string(),
    }];
    let res = match call_single_provider(provider, &resolved, "Balas singkat: OK", &ping_msg, None, None) {
        Ok((_, used_model)) => ProviderTestResult {
            provider: provider.to_string(),
            ok: true,
            status: "connected".to_string(),
            message: format!("Terhubung ke {provider} ({used_model})."),
            latency_ms: Some(t0.elapsed().as_millis() as u64),
            tested_at: tested_at.clone(),
            resolved_model: Some(used_model),
        },
        Err(pe) => ProviderTestResult {
            provider: provider.to_string(),
            ok: false,
            status: pe.status_code,
            message: pe.message,
            latency_ms: Some(t0.elapsed().as_millis() as u64),
            tested_at: tested_at.clone(),
            resolved_model: None,
        },
    };

    ai_settings::update_provider_status(
        provider,
        ProviderConnectionStatus {
            status: if res.ok { "connected".to_string() } else { res.status.clone() },
            message: res.message.clone(),
            latency_ms: res.latency_ms,
            tested_at: Some(tested_at),
        },
    );

    (ai_settings::get_public_vision_settings(), res)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verify_tool_tag_extraction_and_strip() {
        let raw = "<think>cek status</think><omni_tool>{\"name\":\"set_display_refresh_rate\",\"args\":{\"hz\":60}}</omni_tool>";
        let (name, args) = extract_tool_call(raw).expect("parse tool call");
        assert_eq!(name, "set_display_refresh_rate");
        assert_eq!(args["hz"], 60);
        assert_eq!(strip_tool_blocks(raw), "");
    }
}
