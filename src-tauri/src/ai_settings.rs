//! AI Provider Settings, Native Windows DPAPI Secret Storage, and Local Ollama Auto-Detect/Start.
//! Compatible 1:1 with `src/types/vision.ts` while keeping Electron's `vision-settings.json` keys untouched!

use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::time::Duration;

use base64::Engine;
use serde::{Deserialize, Serialize};

use crate::hardware;
use crate::settings::user_data_dir;

pub const DEFAULT_OLLAMA_BASE_URL: &str = "http://127.0.0.1:11434";

pub const ALL_AI_PROVIDERS: [&str; 7] = [
    "openai",
    "gemini",
    "anthropic",
    "groq",
    "openrouter",
    "huggingface",
    "ollama",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderConnectionStatus {
    pub status: String,
    pub message: String,
    pub latency_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tested_at: Option<String>,
}

impl ProviderConnectionStatus {
    pub fn offline(msg: &str) -> Self {
        Self {
            status: "offline".to_string(),
            message: msg.to_string(),
            latency_ms: None,
            tested_at: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderTestResult {
    pub provider: String,
    pub ok: bool,
    pub status: String,
    pub message: String,
    pub latency_ms: Option<u64>,
    pub tested_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved_model: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StoredAiPrefs {
    pub provider: String,
    pub openai_model: String,
    pub gemini_model: String,
    pub anthropic_model: String,
    pub groq_model: String,
    pub open_router_model: String,
    pub hugging_face_model: String,
    pub ollama_model: String,
    pub ollama_base_url: String,
    pub ollama_enabled: bool,
    pub context_aware_chat: bool,
    pub agentic_tools_enabled: bool,
    pub provider_status: HashMap<String, ProviderConnectionStatus>,
}

impl Default for StoredAiPrefs {
    fn default() -> Self {
        let mut status = HashMap::new();
        for p in ALL_AI_PROVIDERS {
            if p == "ollama" {
                status.insert(
                    p.to_string(),
                    ProviderConnectionStatus::offline("Ollama Lokal siap dideteksi (klik Test / Deteksi)"),
                );
            } else {
                status.insert(
                    p.to_string(),
                    ProviderConnectionStatus::offline("AI Offline - Provider belum dikonfigurasi"),
                );
            }
        }
        Self {
            provider: "auto".to_string(),
            openai_model: "gpt-4.1-mini".to_string(),
            gemini_model: "gemini-2.5-flash".to_string(),
            anthropic_model: "claude-sonnet-4-5".to_string(),
            groq_model: "llama-3.3-70b-versatile".to_string(),
            open_router_model: "openrouter/free".to_string(),
            hugging_face_model: "meta-llama/Llama-3.1-8B-Instruct".to_string(),
            ollama_model: "qwen3.5:4b".to_string(),
            ollama_base_url: DEFAULT_OLLAMA_BASE_URL.to_string(),
            ollama_enabled: true,
            context_aware_chat: true,
            agentic_tools_enabled: true,
            provider_status: status,
        }
    }
}

/// Separate Rust DPAPI secret store (never overwrites Electron's safeStorage fields!)
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct RustDpapiSecrets {
    openai_dpapi: Option<String>,
    gemini_dpapi: Option<String>,
    anthropic_dpapi: Option<String>,
    groq_dpapi: Option<String>,
    open_router_dpapi: Option<String>,
    hugging_face_dpapi: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ResolvedAiSettings {
    pub prefs: StoredAiPrefs,
    pub openai_api_key: Option<String>,
    pub gemini_api_key: Option<String>,
    pub anthropic_api_key: Option<String>,
    pub groq_api_key: Option<String>,
    pub open_router_api_key: Option<String>,
    pub hugging_face_api_key: Option<String>,
}

impl ResolvedAiSettings {
    pub fn api_key_for(&self, provider: &str) -> Option<&str> {
        match provider {
            "openai" => self.openai_api_key.as_deref(),
            "gemini" => self.gemini_api_key.as_deref(),
            "anthropic" => self.anthropic_api_key.as_deref(),
            "groq" => self.groq_api_key.as_deref(),
            "openrouter" => self.open_router_api_key.as_deref(),
            "huggingface" => self.hugging_face_api_key.as_deref(),
            _ => None,
        }
        .map(str::trim)
        .filter(|s| !s.is_empty())
    }

    pub fn model_for(&self, provider: &str) -> &str {
        match provider {
            "openai" => &self.prefs.openai_model,
            "gemini" => &self.prefs.gemini_model,
            "anthropic" => &self.prefs.anthropic_model,
            "groq" => &self.prefs.groq_model,
            "openrouter" => &self.prefs.open_router_model,
            "huggingface" => &self.prefs.hugging_face_model,
            "ollama" => &self.prefs.ollama_model,
            _ => &self.prefs.ollama_model,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicVisionSettings {
    pub provider: String,
    pub openai_model: String,
    pub gemini_model: String,
    pub anthropic_model: String,
    pub groq_model: String,
    pub open_router_model: String,
    pub hugging_face_model: String,
    pub ollama_model: String,
    pub ollama_base_url: String,
    pub ollama_enabled: bool,
    pub context_aware_chat: bool,
    pub agentic_tools_enabled: bool,
    pub has_openai_api_key: bool,
    pub has_gemini_api_key: bool,
    pub has_anthropic_api_key: bool,
    pub has_groq_api_key: bool,
    pub has_open_router_api_key: bool,
    pub has_hugging_face_api_key: bool,
    pub masked_openai_api_key: String,
    pub masked_gemini_api_key: String,
    pub masked_anthropic_api_key: String,
    pub masked_groq_api_key: String,
    pub masked_open_router_api_key: String,
    pub masked_hugging_face_api_key: String,
    pub provider_status: HashMap<String, ProviderConnectionStatus>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VisionSettingsInput {
    pub provider: String,
    pub openai_model: String,
    pub gemini_model: String,
    pub anthropic_model: Option<String>,
    pub groq_model: Option<String>,
    pub open_router_model: Option<String>,
    pub hugging_face_model: Option<String>,
    pub ollama_model: Option<String>,
    pub ollama_base_url: Option<String>,
    pub ollama_enabled: Option<bool>,
    pub context_aware_chat: Option<bool>,
    pub agentic_tools_enabled: Option<bool>,
    pub openai_api_key: Option<String>,
    pub gemini_api_key: Option<String>,
    pub anthropic_api_key: Option<String>,
    pub groq_api_key: Option<String>,
    pub open_router_api_key: Option<String>,
    pub hugging_face_api_key: Option<String>,
    pub clear_openai_api_key: Option<bool>,
    pub clear_gemini_api_key: Option<bool>,
    pub clear_anthropic_api_key: Option<bool>,
    pub clear_groq_api_key: Option<bool>,
    pub clear_open_router_api_key: Option<bool>,
    pub clear_hugging_face_api_key: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OllamaLocalStatus {
    pub installed: bool,
    pub running: bool,
    pub binary_path: Option<String>,
    pub base_url: String,
    pub models: Vec<String>,
    pub recommended_model: Option<String>,
}

fn prefs_path() -> PathBuf {
    user_data_dir().join("vision-prefs-rust.json")
}

fn legacy_electron_prefs_path() -> PathBuf {
    user_data_dir().join("vision-settings.json")
}

fn secrets_path() -> PathBuf {
    user_data_dir().join("vision-secrets-rust.json")
}

fn mask_secret(provider: &str, value: &Option<String>) -> String {
    if value.as_deref().map(str::trim).unwrap_or("").is_empty() {
        return String::new();
    }
    match provider {
        "openai" => "sk-....",
        "gemini" => "AIza....",
        "anthropic" => "sk-ant-....",
        "groq" => "gsk_....",
        "openrouter" => "sk-or-....",
        "huggingface" => "hf_....",
        _ => "****",
    }
    .to_string()
}

fn encrypt_dpapi_b64(plain: &str) -> Result<String, String> {
    #[cfg(windows)]
    {
        let enc = hardware::dpapi_protect(plain.as_bytes())?;
        Ok(base64::engine::general_purpose::STANDARD.encode(enc))
    }
    #[cfg(not(windows))]
    {
        Ok(base64::engine::general_purpose::STANDARD.encode(plain.as_bytes()))
    }
}

fn decrypt_dpapi_b64(cipher_b64: &Option<String>) -> Option<String> {
    let raw = cipher_b64.as_deref()?.trim();
    if raw.is_empty() {
        return None;
    }
    let bytes = base64::engine::general_purpose::STANDARD.decode(raw).ok()?;
    #[cfg(windows)]
    {
        let plain = hardware::dpapi_unprotect(&bytes).ok()?;
        let s = String::from_utf8(plain).ok()?.trim().to_string();
        (!s.is_empty()).then_some(s)
    }
    #[cfg(not(windows))]
    {
        let s = String::from_utf8(bytes).ok()?.trim().to_string();
        (!s.is_empty()).then_some(s)
    }
}

fn read_env_key(names: &[&str]) -> Option<String> {
    for &n in names {
        if let Ok(v) = std::env::var(n) {
            let t = v.trim().to_string();
            if !t.is_empty() {
                return Some(t);
            }
        }
    }
    None
}

fn load_stored_prefs() -> StoredAiPrefs {
    let mut prefs = fs::read_to_string(prefs_path())
        .or_else(|_| fs::read_to_string(legacy_electron_prefs_path()))
        .ok()
        .and_then(|raw| serde_json::from_str::<StoredAiPrefs>(&raw).ok())
        .unwrap_or_default();

    let defaults = StoredAiPrefs::default();
    for p in ALL_AI_PROVIDERS {
        prefs
            .provider_status
            .entry(p.to_string())
            .or_insert_with(|| defaults.provider_status.get(p).cloned().unwrap_or_else(|| ProviderConnectionStatus::offline("Offline")));
    }
    prefs
}

fn save_stored_prefs(prefs: &StoredAiPrefs) {
    if let Ok(json) = serde_json::to_string_pretty(prefs) {
        let _ = fs::write(prefs_path(), json);
    }
}

fn load_secrets() -> RustDpapiSecrets {
    fs::read_to_string(secrets_path())
        .ok()
        .and_then(|raw| serde_json::from_str::<RustDpapiSecrets>(&raw).ok())
        .unwrap_or_default()
}

fn save_secrets(sec: &RustDpapiSecrets) {
    if let Ok(json) = serde_json::to_string_pretty(sec) {
        let _ = fs::write(secrets_path(), json);
    }
}

pub fn load_resolved_settings() -> ResolvedAiSettings {
    let prefs = load_stored_prefs();
    let sec = load_secrets();

    ResolvedAiSettings {
        prefs,
        openai_api_key: decrypt_dpapi_b64(&sec.openai_dpapi)
            .or_else(|| read_env_key(&["OPENAI_API_KEY"])),
        gemini_api_key: decrypt_dpapi_b64(&sec.gemini_dpapi)
            .or_else(|| read_env_key(&["GEMINI_API_KEY", "GOOGLE_API_KEY"])),
        anthropic_api_key: decrypt_dpapi_b64(&sec.anthropic_dpapi)
            .or_else(|| read_env_key(&["ANTHROPIC_API_KEY"])),
        groq_api_key: decrypt_dpapi_b64(&sec.groq_dpapi)
            .or_else(|| read_env_key(&["GROQ_API_KEY"])),
        open_router_api_key: decrypt_dpapi_b64(&sec.open_router_dpapi)
            .or_else(|| read_env_key(&["OPENROUTER_API_KEY"])),
        hugging_face_api_key: decrypt_dpapi_b64(&sec.hugging_face_dpapi)
            .or_else(|| read_env_key(&["HUGGINGFACE_API_KEY", "HF_TOKEN"])),
    }
}

pub fn to_public_settings(res: &ResolvedAiSettings) -> PublicVisionSettings {
    PublicVisionSettings {
        provider: res.prefs.provider.clone(),
        openai_model: res.prefs.openai_model.clone(),
        gemini_model: res.prefs.gemini_model.clone(),
        anthropic_model: res.prefs.anthropic_model.clone(),
        groq_model: res.prefs.groq_model.clone(),
        open_router_model: res.prefs.open_router_model.clone(),
        hugging_face_model: res.prefs.hugging_face_model.clone(),
        ollama_model: res.prefs.ollama_model.clone(),
        ollama_base_url: res.prefs.ollama_base_url.clone(),
        ollama_enabled: res.prefs.ollama_enabled,
        context_aware_chat: res.prefs.context_aware_chat,
        agentic_tools_enabled: res.prefs.agentic_tools_enabled,
        has_openai_api_key: res.openai_api_key.is_some(),
        has_gemini_api_key: res.gemini_api_key.is_some(),
        has_anthropic_api_key: res.anthropic_api_key.is_some(),
        has_groq_api_key: res.groq_api_key.is_some(),
        has_open_router_api_key: res.open_router_api_key.is_some(),
        has_hugging_face_api_key: res.hugging_face_api_key.is_some(),
        masked_openai_api_key: mask_secret("openai", &res.openai_api_key),
        masked_gemini_api_key: mask_secret("gemini", &res.gemini_api_key),
        masked_anthropic_api_key: mask_secret("anthropic", &res.anthropic_api_key),
        masked_groq_api_key: mask_secret("groq", &res.groq_api_key),
        masked_open_router_api_key: mask_secret("openrouter", &res.open_router_api_key),
        masked_hugging_face_api_key: mask_secret("huggingface", &res.hugging_face_api_key),
        provider_status: res.prefs.provider_status.clone(),
    }
}

pub fn get_public_vision_settings() -> PublicVisionSettings {
    to_public_settings(&load_resolved_settings())
}

pub fn save_vision_settings(input: VisionSettingsInput) -> Result<PublicVisionSettings, String> {
    let mut prefs = load_stored_prefs();
    let mut sec = load_secrets();

    let valid_providers = [
        "auto",
        "openai",
        "gemini",
        "anthropic",
        "groq",
        "openrouter",
        "huggingface",
        "ollama",
    ];
    if valid_providers.contains(&input.provider.as_str()) {
        prefs.provider = input.provider;
    }
    if !input.openai_model.trim().is_empty() {
        prefs.openai_model = input.openai_model.trim().to_string();
    }
    if !input.gemini_model.trim().is_empty() {
        prefs.gemini_model = input.gemini_model.trim().to_string();
    }
    if let Some(m) = input.anthropic_model.filter(|s| !s.trim().is_empty()) {
        prefs.anthropic_model = m.trim().to_string();
    }
    if let Some(m) = input.groq_model.filter(|s| !s.trim().is_empty()) {
        prefs.groq_model = m.trim().to_string();
    }
    if let Some(m) = input.open_router_model.filter(|s| !s.trim().is_empty()) {
        prefs.open_router_model = m.trim().to_string();
    }
    if let Some(m) = input.hugging_face_model.filter(|s| !s.trim().is_empty()) {
        prefs.hugging_face_model = m.trim().to_string();
    }
    if let Some(m) = input.ollama_model.filter(|s| !s.trim().is_empty()) {
        prefs.ollama_model = m.trim().to_string();
    }
    if let Some(u) = input.ollama_base_url.filter(|s| !s.trim().is_empty()) {
        prefs.ollama_base_url = u.trim().trim_end_matches('/').to_string();
    }
    if let Some(v) = input.ollama_enabled {
        prefs.ollama_enabled = v;
    }
    if let Some(v) = input.context_aware_chat {
        prefs.context_aware_chat = v;
    }
    if let Some(v) = input.agentic_tools_enabled {
        prefs.agentic_tools_enabled = v;
    }

    update_secret_slot(&mut sec.openai_dpapi, input.openai_api_key, input.clear_openai_api_key)?;
    update_secret_slot(&mut sec.gemini_dpapi, input.gemini_api_key, input.clear_gemini_api_key)?;
    update_secret_slot(&mut sec.anthropic_dpapi, input.anthropic_api_key, input.clear_anthropic_api_key)?;
    update_secret_slot(&mut sec.groq_dpapi, input.groq_api_key, input.clear_groq_api_key)?;
    update_secret_slot(&mut sec.open_router_dpapi, input.open_router_api_key, input.clear_open_router_api_key)?;
    update_secret_slot(&mut sec.hugging_face_dpapi, input.hugging_face_api_key, input.clear_hugging_face_api_key)?;

    save_stored_prefs(&prefs);
    save_secrets(&sec);
    Ok(get_public_vision_settings())
}

fn update_secret_slot(
    slot: &mut Option<String>,
    incoming: Option<String>,
    clear: Option<bool>,
) -> Result<(), String> {
    if clear == Some(true) {
        *slot = None;
        return Ok(());
    }
    if let Some(val) = incoming {
        let trimmed = val.trim();
        if !trimmed.is_empty() && !trimmed.contains("....") {
            *slot = Some(encrypt_dpapi_b64(trimmed)?);
        }
    }
    Ok(())
}

pub fn remove_provider_api_key(provider: &str) -> PublicVisionSettings {
    let mut sec = load_secrets();
    match provider {
        "openai" => sec.openai_dpapi = None,
        "gemini" => sec.gemini_dpapi = None,
        "anthropic" => sec.anthropic_dpapi = None,
        "groq" => sec.groq_dpapi = None,
        "openrouter" => sec.open_router_dpapi = None,
        "huggingface" => sec.hugging_face_dpapi = None,
        _ => {}
    }
    save_secrets(&sec);
    let mut prefs = load_stored_prefs();
    prefs.provider_status.insert(
        provider.to_string(),
        ProviderConnectionStatus::offline("API Key dihapus"),
    );
    save_stored_prefs(&prefs);
    get_public_vision_settings()
}

pub fn update_provider_status(provider: &str, status: ProviderConnectionStatus) {
    let mut prefs = load_stored_prefs();
    prefs.provider_status.insert(provider.to_string(), status);
    save_stored_prefs(&prefs);
}

/* ============================================================================
 * Local Ollama Auto-Detect (Zero-Spawn Disk Manifest + Live HTTP) & Auto-Start
 * ============================================================================ */

pub fn find_ollama_binary() -> Option<PathBuf> {
    let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let prog = std::env::var("ProgramFiles").unwrap_or_else(|_| r"C:\Program Files".to_string());
    let candidates = [
        PathBuf::from(local).join("Programs").join("Ollama").join("ollama.exe"),
        PathBuf::from(prog).join("Ollama").join("ollama.exe"),
    ];
    candidates.into_iter().find(|p| p.exists())
}

pub fn read_disk_ollama_models() -> Vec<String> {
    let home = std::env::var("USERPROFILE").unwrap_or_default();
    let base = PathBuf::from(home)
        .join(".ollama")
        .join("models")
        .join("manifests")
        .join("registry.ollama.ai");
    let mut out = BTreeSet::new();
    let Ok(ns_entries) = fs::read_dir(&base) else {
        return Vec::new();
    };
    for ns in ns_entries.flatten() {
        if !ns.path().is_dir() {
            continue;
        }
        let ns_name = ns.file_name().to_string_lossy().to_string();
        let Ok(repos) = fs::read_dir(ns.path()) else {
            continue;
        };
        for repo in repos.flatten() {
            if !repo.path().is_dir() {
                continue;
            }
            let repo_name = repo.file_name().to_string_lossy().to_string();
            let Ok(tags) = fs::read_dir(repo.path()) else {
                continue;
            };
            for tag in tags.flatten() {
                if !tag.path().is_file() {
                    continue;
                }
                let tag_name = tag.file_name().to_string_lossy().to_string();
                let prefix = if ns_name == "library" {
                    String::new()
                } else {
                    format!("{ns_name}/")
                };
                out.insert(format!("{prefix}{repo_name}:{tag_name}"));
            }
        }
    }
    out.into_iter().collect()
}

fn pick_recommended_ollama_model(models: &[String]) -> Option<String> {
    if models.is_empty() {
        return None;
    }
    let local_only: Vec<&String> = models
        .iter()
        .filter(|m| !m.to_ascii_lowercase().ends_with(":cloud"))
        .collect();
    if let Some(first) = local_only.first() {
        return Some((*first).clone());
    }
    models.first().cloned()
}

pub fn fetch_live_ollama_tags(base_url: &str) -> Option<Vec<String>> {
    let url = format!("{}/api/tags", base_url.trim().trim_end_matches('/'));
    let resp = ureq::get(&url)
        .timeout(Duration::from_millis(1500))
        .call()
        .ok()?;
    let json: serde_json::Value = resp.into_json().ok()?;
    let models = json["models"]
        .as_array()?
        .iter()
        .filter_map(|m| m["name"].as_str().map(str::to_string))
        .collect();
    Some(models)
}

pub fn detect_ollama_status(raw_base_url: Option<&str>) -> OllamaLocalStatus {
    let base = raw_base_url
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_OLLAMA_BASE_URL)
        .trim_end_matches('/')
        .to_string();
    let binary = find_ollama_binary();

    if let Some(live) = fetch_live_ollama_tags(&base) {
        let models = if live.is_empty() {
            read_disk_ollama_models()
        } else {
            live
        };
        let rec = pick_recommended_ollama_model(&models);
        return OllamaLocalStatus {
            installed: true,
            running: true,
            binary_path: binary.map(|p| p.to_string_lossy().to_string()),
            base_url: base,
            models,
            recommended_model: rec,
        };
    }

    let disk = read_disk_ollama_models();
    let rec = pick_recommended_ollama_model(&disk);
    OllamaLocalStatus {
        installed: binary.is_some() || !disk.is_empty(),
        running: false,
        binary_path: binary.map(|p| p.to_string_lossy().to_string()),
        base_url: base,
        models: disk,
        recommended_model: rec,
    }
}

pub fn start_ollama_service(raw_base_url: Option<&str>) -> OllamaLocalStatus {
    let current = detect_ollama_status(raw_base_url);
    if current.running {
        return current;
    }
    if let Some(bin) = find_ollama_binary() {
        let mut cmd = Command::new(bin);
        cmd.arg("serve")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            const DETACHED_PROCESS: u32 = 0x0000_0008;
            cmd.creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS);
        }
        let _ = cmd.spawn();
        for _ in 0..16 {
            std::thread::sleep(Duration::from_millis(500));
            let next = detect_ollama_status(raw_base_url);
            if next.running {
                return next;
            }
        }
    }
    detect_ollama_status(raw_base_url)
}
