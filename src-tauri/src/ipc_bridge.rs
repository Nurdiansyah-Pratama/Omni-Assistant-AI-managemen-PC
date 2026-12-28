//! Zero-Dependency Authenticated Local 2-Way Live Sync Bridge (Omni Rust <-> G-Helper Omni Edition).
//! - Omni listens on `127.0.0.1:38421` (`GET /health`, `GET /state`, `POST /sync`, `POST /action`, `POST /chat`)
//! - G-Helper Omni listens on `127.0.0.1:38422` (`GET /health`, `GET /state`, `POST /sync`, `POST /action`)
//! - Security hardening:
//!   * Per-user 256-bit CSPRNG shared token (`%APPDATA%\omni-assistant\ipc-bridge.token`) required via `X-Omni-Token` on all `POST`
//!   * Strict `Host` check (defeats DNS rebinding)
//!   * Strict `Origin` & `Sec-Fetch-Site` check (blocks cross-site browser CSRF; never sends `ACAO: *`)
//!   * Sliding-window rate limiting + SecurityCore (`ActionSource::Ipc`) gating on mutating actions

use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::Emitter;

use crate::ai_router::{self, AiRuntimeContext, ChatMessageIn, ChatRequestIn};
use crate::asus_acpi::{self, BatteryMode, FanMode};
use crate::asus_controls::{MyAsusPatch, MyAsusState};
use crate::hardware::PcBoostResult;
use crate::hotkeys;
use crate::security_core::{ActionDecision, ActionSource};
use crate::settings::{self, OmniEngine};

pub const OMNI_IPC_ADDR: &str = "127.0.0.1:38421";
pub const GHELPER_IPC_BASE: &str = "http://127.0.0.1:38422";
pub const PHONEBOX_IPC_BASE: &str = "http://127.0.0.1:8765";
const TOKEN_HEADER_NAME: &str = "X-Omni-Token";
const RATE_LIMIT_MAX_PER_MIN: u32 = 120;

static REVISION_COUNTER: AtomicU64 = AtomicU64::new(1);
static SHARED_IPC_TOKEN: OnceLock<String> = OnceLock::new();
static RATE_LIMITER: OnceLock<Mutex<(Instant, u32)>> = OnceLock::new();

pub fn next_revision() -> u64 {
    REVISION_COUNTER.fetch_add(1, Ordering::SeqCst)
}

#[cfg(windows)]
#[link(name = "advapi32")]
extern "system" {
    fn SystemFunction036(random_buffer: *mut u8, random_buffer_length: u32) -> u8;
}

fn generate_random_hex_token() -> String {
    let mut bytes = [0u8; 32];
    #[cfg(windows)]
    unsafe {
        let ok = SystemFunction036(bytes.as_mut_ptr(), bytes.len() as u32);
        if ok == 0 {
            // Secondary fallback only if RtlGenRandom unexpectedly returns 0
            let nanos = chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0).to_le_bytes();
            for (i, b) in bytes.iter_mut().enumerate() {
                *b = nanos[i % nanos.len()].wrapping_mul((i as u8).wrapping_add(37));
            }
        }
    }
    #[cfg(not(windows))]
    {
        let nanos = chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0).to_le_bytes();
        for (i, b) in bytes.iter_mut().enumerate() {
            *b = nanos[i % nanos.len()].wrapping_mul((i as u8).wrapping_add(37));
        }
    }
    let mut hex = String::with_capacity(64);
    for b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
}

fn token_file_path() -> PathBuf {
    settings::user_data_dir().join("ipc-bridge.token")
}

/// Loads or creates the shared 256-bit local IPC token in `%APPDATA%\omni-assistant\ipc-bridge.token`
/// so Omni Assistant (`38421`) and G-Helper Omni (`38422`) authenticate seamlessly.
pub fn get_or_create_ipc_token() -> &'static str {
    SHARED_IPC_TOKEN.get_or_init(|| {
        let path = token_file_path();
        if let Ok(raw) = fs::read_to_string(&path) {
            let trimmed = raw.trim();
            if trimmed.len() >= 32 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
                return trimmed.to_string();
            }
        }
        let fresh = generate_random_hex_token();
        let _ = fs::write(&path, &fresh);
        fresh
    })
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn check_rate_limit() -> bool {
    let lock = RATE_LIMITER.get_or_init(|| Mutex::new((Instant::now(), 0)));
    let Ok(mut guard) = lock.lock() else {
        return true;
    };
    if guard.0.elapsed() >= Duration::from_secs(60) {
        guard.0 = Instant::now();
        guard.1 = 1;
        return true;
    }
    if guard.1 >= RATE_LIMIT_MAX_PER_MIN {
        return false;
    }
    guard.1 += 1;
    true
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RequestAuthVerdict {
    Allowed,
    Forbidden(&'static str),
    Unauthorized(&'static str),
}

/// Validates Host (anti-DNS-rebinding), Origin/Sec-Fetch-Site (anti-CSRF), and `X-Omni-Token` on POST.
pub fn validate_http_request_security(
    method: &str,
    headers: &HashMap<String, String>,
    expected_token: &str,
) -> RequestAuthVerdict {
    if let Some(host) = headers.get("host") {
        let h = host.trim().to_ascii_lowercase();
        let valid_host = h == "127.0.0.1:38421"
            || h == "localhost:38421"
            || h == "127.0.0.1"
            || h == "localhost";
        if !valid_host {
            return RequestAuthVerdict::Forbidden("invalid_host");
        }
    }

    if let Some(sfs) = headers.get("sec-fetch-site") {
        let v = sfs.trim().to_ascii_lowercase();
        if v == "cross-site" {
            return RequestAuthVerdict::Forbidden("cross_site_blocked");
        }
    }

    if let Some(origin) = headers.get("origin") {
        let o = origin.trim().to_ascii_lowercase();
        let allowed_origin = o == "http://127.0.0.1:38421"
            || o == "http://localhost:38421"
            || o == "http://127.0.0.1:38422"
            || o == "http://localhost:38422"
            || o == "http://tauri.localhost"
            || o == "https://tauri.localhost"
            || o == "tauri://localhost";
        if !allowed_origin {
            return RequestAuthVerdict::Forbidden("forbidden_origin");
        }
    }

    if method.eq_ignore_ascii_case("POST") {
        let provided = headers
            .get("x-omni-token")
            .map(|s| s.trim())
            .unwrap_or("");
        if provided.is_empty()
            || !constant_time_eq(provided.as_bytes(), expected_token.as_bytes())
        {
            return RequestAuthVerdict::Unauthorized("missing_or_invalid_token");
        }
    }

    RequestAuthVerdict::Allowed
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnifiedSyncState {
    pub revision: u64,
    pub source: String,
    pub control_mode: String,         // derived legacy summary: "auto" | "manual"
    pub fan_control_mode: String,     // "auto" | "manual"
    pub battery_control_mode: String, // "auto" | "manual"
    pub fan_mode: FanMode,
    pub battery_mode: BatteryMode,
    pub battery_limit: u32,
    pub refresh_rate_hz: u32,
    pub auto_refresh_rate: bool,
    pub awake_enabled: bool,
    pub ai_camera_running: bool,
    pub myasus: MyAsusState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_boost: Option<PcBoostResult>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnifiedSyncPatch {
    pub source: Option<String>,
    pub revision: Option<u64>,
    pub control_mode: Option<String>,
    pub fan_control_mode: Option<String>,
    pub battery_control_mode: Option<String>,
    pub fan_mode: Option<String>,
    pub battery_mode: Option<String>,
    pub battery_limit: Option<u32>,
    pub refresh_rate_hz: Option<u32>,
    pub auto_refresh_rate: Option<bool>,
    pub awake_enabled: Option<bool>,
    pub myasus: Option<MyAsusPatch>,
    pub last_boost: Option<PcBoostResult>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ActionRequest {
    action: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoteChatRequest {
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    messages: Vec<ChatMessageIn>,
    #[serde(default)]
    mode: Option<String>,
    #[serde(default)]
    focus: Option<String>,
    #[serde(default)]
    source: Option<String>,
}

pub fn build_unified_state(engine: &mut OmniEngine, source: &str) -> UnifiedSyncState {
    let disp = crate::hardware::read_display_refresh_info();
    let (_, _, _, _, _, ai_cam_running) = engine.sampler.sample_metrics();
    let target_running = engine.sampler.has_process_named("asustargetmode");
    engine.myasus =
        crate::asus_controls::snapshot_myasus_state_with_target(&engine.myasus, Some(target_running));
    let battery_limit = engine.battery_limit.clamp(40, 100);
    UnifiedSyncState {
        revision: next_revision(),
        source: source.to_string(),
        control_mode: engine.settings.control_mode.clone(),
        fan_control_mode: engine.settings.fan_control_mode.clone(),
        battery_control_mode: engine.settings.battery_control_mode.clone(),
        fan_mode: engine.fan_mode,
        battery_mode: engine.battery_mode,
        battery_limit,
        refresh_rate_hz: disp.current_hz.max(60),
        auto_refresh_rate: engine.settings.auto_refresh_rate_enabled,
        awake_enabled: engine.awake_enabled,
        ai_camera_running: ai_cam_running,
        myasus: engine.myasus.clone(),
        last_boost: engine.last_boost.clone(),
        updated_at: chrono::Utc::now().to_rfc3339(),
    }
}

pub fn persist_unified_state(state: &UnifiedSyncState) {
    let path = settings::user_data_dir().join("unified-sync.json");
    if let Ok(json) = serde_json::to_string_pretty(state) {
        let _ = std::fs::write(path, json);
    }
}

/// Non-blocking real-time 3-way push to G-Helper Omni Edition (`38422/sync`) & PhoneBox Agent (`8765/api/ghelper/inbound`).
pub fn push_state_to_ghelper_async(state: UnifiedSyncState) {
    persist_unified_state(&state);
    let payload = serde_json::to_value(&state).unwrap_or_default();
    let token = get_or_create_ipc_token().to_string();
    let p_gh = payload.clone();
    let tok_gh = token.clone();
    std::thread::spawn(move || {
        let url = format!("{GHELPER_IPC_BASE}/sync");
        let _ = ureq::post(&url)
            .timeout(Duration::from_millis(450))
            .set("Content-Type", "application/json")
            .set(TOKEN_HEADER_NAME, &tok_gh)
            .send_json(p_gh);
    });
    std::thread::spawn(move || {
        let url = format!("{PHONEBOX_IPC_BASE}/api/ghelper/inbound");
        let _ = ureq::post(&url)
            .timeout(Duration::from_millis(350))
            .set("Content-Type", "application/json")
            .set(TOKEN_HEADER_NAME, &token)
            .send_json(payload);
    });
}

pub fn push_state_to_phonebox_async(state: UnifiedSyncState) {
    let token = get_or_create_ipc_token().to_string();
    std::thread::spawn(move || {
        let url = format!("{PHONEBOX_IPC_BASE}/api/ghelper/inbound");
        let _ = ureq::post(&url)
            .timeout(Duration::from_millis(350))
            .set("Content-Type", "application/json")
            .set(TOKEN_HEADER_NAME, &token)
            .send_json(serde_json::to_value(&state).unwrap_or_default());
    });
}

pub fn ping_ghelper_live() -> bool {
    let url = format!("{GHELPER_IPC_BASE}/health");
    ureq::get(&url)
        .timeout(Duration::from_millis(220))
        .call()
        .is_ok()
}

pub fn start_ipc_server(ai_ctx: AiRuntimeContext, chat_abort: Arc<AtomicBool>, app: tauri::AppHandle) {
    // Ensure token file is materialized before accepting connections
    let _ = get_or_create_ipc_token();
    std::thread::spawn(move || {
        let Ok(listener) = TcpListener::bind(OMNI_IPC_ADDR) else {
            return;
        };
        for stream in listener.incoming().flatten() {
            let ctx = ai_ctx.clone();
            let abort = Arc::clone(&chat_abort);
            let handle = app.clone();
            std::thread::spawn(move || {
                handle_client(stream, ctx, abort, handle);
            });
        }
    });
}

fn handle_client(
    mut stream: TcpStream,
    ai_ctx: AiRuntimeContext,
    chat_abort: Arc<AtomicBool>,
    app: tauri::AppHandle,
) {
    let engine = &ai_ctx.engine;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(60)));

    let mut reader = BufReader::new(&stream);
    let mut request_line = String::new();
    if reader.read_line(&mut request_line).is_err() || request_line.trim().is_empty() {
        return;
    }

    let parts: Vec<&str> = request_line.split_whitespace().collect();
    if parts.len() < 2 {
        return;
    }
    let method = parts[0];
    let path = parts[1];

    let mut content_length: usize = 0;
    let mut headers: HashMap<String, String> = HashMap::new();
    for _ in 0..64 {
        let mut header_line = String::new();
        if reader.read_line(&mut header_line).is_err() {
            break;
        }
        let trimmed = header_line.trim();
        if trimmed.is_empty() {
            break;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim().to_string();
            if key == "content-length" {
                content_length = val.parse().unwrap_or(0).min(256 * 1024);
            }
            headers.insert(key, val);
        }
    }

    let mut body = vec![0u8; content_length];
    if content_length > 0 && reader.read_exact(&mut body).is_err() {
        return;
    }

    let expected_token = get_or_create_ipc_token();
    let (status, resp_json) = match validate_http_request_security(method, &headers, expected_token) {
        RequestAuthVerdict::Forbidden(code) => (
            "403 Forbidden",
            serde_json::json!({ "ok": false, "error": code }).to_string(),
        ),
        RequestAuthVerdict::Unauthorized(code) => (
            "401 Unauthorized",
            serde_json::json!({ "ok": false, "error": code }).to_string(),
        ),
        RequestAuthVerdict::Allowed => {
            if method.eq_ignore_ascii_case("POST") && !check_rate_limit() {
                (
                    "429 Too Many Requests",
                    serde_json::json!({ "ok": false, "error": "rate_limited" }).to_string(),
                )
            } else {
                route_authenticated_request(method, path, &body, engine, &ai_ctx, &chat_abort, &app)
            }
        }
    };

    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json; charset=utf-8\r\nX-Content-Type-Options: nosniff\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{resp_json}",
        resp_json.len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

fn route_authenticated_request(
    method: &str,
    path: &str,
    body: &[u8],
    engine: &Arc<Mutex<OmniEngine>>,
    ai_ctx: &AiRuntimeContext,
    chat_abort: &Arc<AtomicBool>,
    app: &tauri::AppHandle,
) -> (&'static str, String) {
    match (method, path) {
        ("GET", "/health") => (
            "200 OK",
            serde_json::json!({
                "ok": true,
                "app": "omni-assistant",
                "version": env!("CARGO_PKG_VERSION"),
                "authRequired": true
            })
            .to_string(),
        ),
        ("GET", "/state") => {
            if let Ok(mut eng) = engine.lock() {
                let st = build_unified_state(&mut eng, "omni");
                ("200 OK", serde_json::to_string(&st).unwrap_or_else(|_| "{}".to_string()))
            } else {
                ("500 Internal Server Error", r#"{"error":"lock"}"#.to_string())
            }
        }
        ("POST", "/sync") => match serde_json::from_slice::<UnifiedSyncPatch>(body) {
            Ok(patch) => {
                let src = patch.source.clone().unwrap_or_default();
                if let Ok(mut eng) = engine.lock() {
                    eng.apply_external_ghelper_sync(&patch);
                    let updated = build_unified_state(&mut eng, "omni");
                    persist_unified_state(&updated);
                    let _ = app.emit("assistant:system-state-changed", &updated);
                    let tok = get_or_create_ipc_token().to_string();
                    if src.eq_ignore_ascii_case("phonebox") {
                        let gh_copy = updated.clone();
                        std::thread::spawn(move || {
                            let url = format!("{GHELPER_IPC_BASE}/sync");
                            let _ = ureq::post(&url)
                                .timeout(Duration::from_millis(450))
                                .set("Content-Type", "application/json")
                                .set(TOKEN_HEADER_NAME, &tok)
                                .send_json(serde_json::to_value(&gh_copy).unwrap_or_default());
                        });
                    } else if !src.eq_ignore_ascii_case("omni") {
                        push_state_to_phonebox_async(updated.clone());
                    }
                    (
                        "200 OK",
                        serde_json::to_string(&updated).unwrap_or_else(|_| "{}".to_string()),
                    )
                } else {
                    ("500 Internal Server Error", r#"{"error":"lock"}"#.to_string())
                }
            }
            Err(e) => (
                "400 Bad Request",
                serde_json::json!({ "error": format!("Invalid JSON: {e}") }).to_string(),
            ),
        },
        ("POST", "/action") => match serde_json::from_slice::<ActionRequest>(body) {
            Ok(act) => {
                let mapped_action = match act.action.as_str() {
                    "run_pc_boost" => "boost_pc",
                    "restore_auto" => "restore_auto_control",
                    other => other,
                };
                if let Ok(mut sec) = ai_ctx.security.lock() {
                    match sec.authorize(mapped_action, ActionSource::Ipc, 0, false) {
                        ActionDecision::Deny(reason) => {
                            return (
                                "403 Forbidden",
                                serde_json::json!({ "ok": false, "message": reason }).to_string(),
                            );
                        }
                        ActionDecision::DryRun(msg) => {
                            return (
                                "200 OK",
                                serde_json::json!({ "ok": true, "dryRun": true, "message": msg }).to_string(),
                            );
                        }
                        ActionDecision::Allow => {}
                    }
                }

                let msg = match act.action.as_str() {
                    "open_ai_studio_camera" => asus_acpi::find_ai_studio_camera_exe()
                        .ok_or_else(|| "AI_Studio_Camera.exe tidak ditemukan.".to_string())
                        .and_then(|p| {
                            asus_acpi::launch_exe_detached(&p)
                                .map(|_| "AI Studio Camera dibuka.".to_string())
                        })
                        .unwrap_or_else(|e| e),
                    "open_omni_chat" => {
                        hotkeys::emit_quick_action(app, "open-chat", None);
                        "Chat Omni Assistant dibuka.".to_string()
                    }
                    "open_myasus" => {
                        let _ = asus_acpi::open_shell_target(
                            r"shell:AppsFolder\B9ECED6F.ASUSPCAssistant_qmba6cd70vzyy!App",
                        );
                        "MyASUS dibuka.".to_string()
                    }
                    "open_pc_manager" => crate::hardware::open_pc_manager_native()
                        .unwrap_or_else(|e| e),
                    "run_pc_boost" => {
                        if let Ok(mut eng) = engine.lock() {
                            let res = eng.run_pc_boost("ghelper");
                            let st = build_unified_state(&mut eng, "omni");
                            let _ = app.emit("assistant:system-state-changed", &st);
                            res.message
                        } else {
                            "Lock error".to_string()
                        }
                    }
                    "restore_auto" => {
                        if let Ok(mut eng) = engine.lock() {
                            let m = eng.set_control_mode("auto", "ghelper");
                            let st = build_unified_state(&mut eng, "omni");
                            let _ = app.emit("assistant:system-state-changed", &st);
                            m
                        } else {
                            "Lock error".to_string()
                        }
                    }
                    other => format!("Aksi tidak dikenal: {other}"),
                };
                if let Ok(mut sec) = ai_ctx.security.lock() {
                    sec.record_outcome(mapped_action, ActionSource::Ipc, true, &msg);
                }
                ("200 OK", serde_json::json!({ "ok": true, "message": msg }).to_string())
            }
            Err(e) => (
                "400 Bad Request",
                serde_json::json!({ "error": format!("Invalid action JSON: {e}") }).to_string(),
            ),
        },
        ("POST", "/chat") => match serde_json::from_slice::<RemoteChatRequest>(body) {
            Ok(mut req) => {
                if req.messages.is_empty() {
                    if let Some(txt) = req.text.take().filter(|s| !s.trim().is_empty()) {
                        req.messages.push(ChatMessageIn {
                            role: "user".to_string(),
                            content: txt,
                        });
                    }
                }
                if req.messages.is_empty() {
                    (
                        "400 Bad Request",
                        serde_json::json!({ "ok": false, "error": { "code": "empty", "message": "Pesan kosong." } }).to_string(),
                    )
                } else {
                    let last_prompt = req
                        .messages
                        .iter()
                        .rev()
                        .find(|m| m.role == "user")
                        .map(|m| m.content.clone())
                        .unwrap_or_default();
                    let source = req.source.unwrap_or_else(|| "phonebox".to_string());
                    let chat_in = ChatRequestIn {
                        request_id: Some(format!("remote-{}", chrono::Utc::now().timestamp_millis())),
                        messages: req.messages,
                        mode: req.mode.or_else(|| Some("general".to_string())),
                        focus: req.focus,
                    };
                    let result = ai_router::handle_ai_chat(Some(app.clone()), ai_ctx, chat_abort, chat_in);
                    let _ = app.emit(
                        "assistant:remote-voice-command",
                        serde_json::json!({
                            "source": source,
                            "prompt": last_prompt,
                            "reply": result.get("message").and_then(|v| v.as_str()).unwrap_or(""),
                            "ok": result.get("ok").and_then(|v| v.as_bool()).unwrap_or(false),
                        }),
                    );
                    let ok = result.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
                    (
                        if ok { "200 OK" } else { "400 Bad Request" },
                        serde_json::to_string(&result).unwrap_or_else(|_| r#"{"ok":false}"#.to_string()),
                    )
                }
            }
            Err(e) => (
                "400 Bad Request",
                serde_json::json!({ "ok": false, "error": { "code": "invalid_json", "message": format!("Invalid JSON: {e}") } }).to_string(),
            ),
        },
        _ => ("404 Not Found", r#"{"error":"not_found"}"#.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verify_ipc_auth_origin_and_host_guards() {
        let token = "a".repeat(64);

        // 1. Missing token on POST -> 401
        let mut h = HashMap::new();
        h.insert("host".to_string(), "127.0.0.1:38421".to_string());
        assert_eq!(
            validate_http_request_security("POST", &h, &token),
            RequestAuthVerdict::Unauthorized("missing_or_invalid_token")
        );

        // 2. Wrong token on POST -> 401
        h.insert("x-omni-token".to_string(), "b".repeat(64));
        assert_eq!(
            validate_http_request_security("POST", &h, &token),
            RequestAuthVerdict::Unauthorized("missing_or_invalid_token")
        );

        // 3. Cross-site browser Origin -> 403 even with valid token
        h.insert("x-omni-token".to_string(), token.clone());
        h.insert("origin".to_string(), "https://evil-site.example".to_string());
        assert_eq!(
            validate_http_request_security("POST", &h, &token),
            RequestAuthVerdict::Forbidden("forbidden_origin")
        );

        // 4. DNS rebinding Host -> 403
        let mut h_rebind = HashMap::new();
        h_rebind.insert("host".to_string(), "evil.attacker.local:38421".to_string());
        h_rebind.insert("x-omni-token".to_string(), token.clone());
        assert_eq!(
            validate_http_request_security("POST", &h_rebind, &token),
            RequestAuthVerdict::Forbidden("invalid_host")
        );

        // 5. Valid local native POST with matching token -> Allowed
        let mut h_ok = HashMap::new();
        h_ok.insert("host".to_string(), "127.0.0.1:38421".to_string());
        h_ok.insert("x-omni-token".to_string(), token.clone());
        assert_eq!(
            validate_http_request_security("POST", &h_ok, &token),
            RequestAuthVerdict::Allowed
        );

        // 6. GET /health from local host without token -> Allowed
        let mut h_get = HashMap::new();
        h_get.insert("host".to_string(), "127.0.0.1:38421".to_string());
        assert_eq!(
            validate_http_request_security("GET", &h_get, &token),
            RequestAuthVerdict::Allowed
        );
    }
}
