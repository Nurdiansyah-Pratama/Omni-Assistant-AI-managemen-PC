//! Native Windows Music Dance Mode Detector (SMTC + WASAPI Multi-Endpoint Peak).
//!
//! - Uses Windows Global System Media Transport Controls (WinRT `Media_Control`) to detect
//!   active playback from Spotify, Chrome/Edge/Brave/Firefox (YouTube, YouTube Music, SoundCloud),
//!   Apple Music, VLC, Media Player, etc., including track title, artist, and source app.
//! - Uses WASAPI `IAudioMeterInformation` across active non-muted render endpoints (works cleanly
//!   even when audio routes through virtual enhancers like FxSound Speakers -> Realtek Speakers).
//! - Applies a Smart Media Filter so meetings/calls (Zoom, Google Meet, Teams, WhatsApp Call)
//!   and notification sounds never trigger dancing.
//! - Adaptive polling: ~1.2s when idle (~0.02% CPU), ~280ms while dancing, emitting Tauri events
//!   only on meaningful state changes.

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MediaDanceState {
    pub enabled: bool,
    pub dancing: bool,
    pub playing: bool,
    pub title: String,
    pub artist: String,
    pub source_app: String,
    pub peak: f32,
    pub tempo_scale: f32,
}

impl Default for MediaDanceState {
    fn default() -> Self {
        Self {
            enabled: true,
            dancing: false,
            playing: false,
            title: String::new(),
            artist: String::new(),
            source_app: String::new(),
            peak: 0.0,
            tempo_scale: 1.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedDanceConfig {
    enabled: bool,
}

pub struct MediaDanceController {
    enabled: AtomicBool,
    state: Mutex<MediaDanceState>,
    app_handle: Mutex<Option<AppHandle>>,
}

static GLOBAL_CONTROLLER: OnceLock<Arc<MediaDanceController>> = OnceLock::new();

pub fn global() -> &'static Arc<MediaDanceController> {
    GLOBAL_CONTROLLER.get_or_init(MediaDanceController::new)
}

impl MediaDanceController {
    pub fn new() -> Arc<Self> {
        let enabled = load_persisted_enabled();
        let initial = MediaDanceState {
            enabled,
            ..MediaDanceState::default()
        };
        Arc::new(Self {
            enabled: AtomicBool::new(enabled),
            state: Mutex::new(initial),
            app_handle: Mutex::new(None),
        })
    }

    pub fn is_enabled(&self) -> bool {
        self.enabled.load(Ordering::Relaxed)
    }

    pub fn get_state(&self) -> MediaDanceState {
        self.state
            .lock()
            .map(|s| s.clone())
            .unwrap_or_else(|_| MediaDanceState {
                enabled: self.is_enabled(),
                ..MediaDanceState::default()
            })
    }

    pub fn set_enabled(&self, enabled: bool) -> MediaDanceState {
        self.enabled.store(enabled, Ordering::Relaxed);
        save_persisted_enabled(enabled);

        let next = {
            let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            st.enabled = enabled;
            if !enabled {
                st.dancing = false;
                st.peak = 0.0;
                st.tempo_scale = 1.0;
            }
            st.clone()
        };

        self.emit_state(&next);
        next
    }

    fn emit_state(&self, snapshot: &MediaDanceState) {
        if let Ok(guard) = self.app_handle.lock() {
            if let Some(app) = guard.as_ref() {
                let _ = app.emit("assistant:media-dance", snapshot);
            }
        }
    }

    pub fn start_monitor(self: &Arc<Self>, app: AppHandle) {
        if let Ok(mut guard) = self.app_handle.lock() {
            *guard = Some(app);
        }

        let ctrl = Arc::clone(self);
        std::thread::spawn(move || {
            monitor_loop(ctrl);
        });
    }
}

fn config_path() -> PathBuf {
    crate::settings::user_data_dir().join("music-dance.json")
}

fn load_persisted_enabled() -> bool {
    let path = config_path();
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<PersistedDanceConfig>(&raw).ok())
        .map(|c| c.enabled)
        .unwrap_or(true)
}

fn save_persisted_enabled(enabled: bool) {
    let path = config_path();
    if let Ok(raw) = serde_json::to_string_pretty(&PersistedDanceConfig { enabled }) {
        let _ = fs::write(path, raw);
    }
}

/* ============================================================================
 * Smart Media Filter (Spotify + Web Players + Local Players; Skip Meetings/Calls)
 * ============================================================================ */

#[derive(Debug, Clone, Default)]
pub struct ActiveMediaSession {
    pub playing: bool,
    pub title: String,
    pub artist: String,
    pub source_app_raw: String,
    pub source_app_label: String,
}

pub fn prettify_source_app(raw: &str) -> String {
    let low = raw.trim().to_ascii_lowercase();
    if low.is_empty() {
        return "Pemutar Musik".to_string();
    }
    if low.contains("spotify") {
        return "Spotify".to_string();
    }
    if low.contains("msedge") || low.contains("edge") {
        return "Edge".to_string();
    }
    if low.contains("chrome") {
        return "Chrome".to_string();
    }
    if low.contains("brave") {
        return "Brave".to_string();
    }
    if low.contains("firefox") || low.contains("mozilla") {
        return "Firefox".to_string();
    }
    if low.contains("opera") {
        return "Opera".to_string();
    }
    if low.contains("vivaldi") {
        return "Vivaldi".to_string();
    }
    if low.contains("applemusic") || low.contains("itunes") {
        return "Apple Music".to_string();
    }
    if low.contains("zunemusic") || low.contains("mediaplayer") {
        return "Media Player".to_string();
    }
    if low.contains("vlc") {
        return "VLC".to_string();
    }
    if low.contains("foobar") {
        return "foobar2000".to_string();
    }
    if low.contains("musicbee") {
        return "MusicBee".to_string();
    }
    if low.contains("aimp") {
        return "AIMP".to_string();
    }
    if low.contains("tidal") {
        return "TIDAL".to_string();
    }
    if low.contains("deezer") {
        return "Deezer".to_string();
    }
    if low.contains("soundcloud") {
        return "SoundCloud".to_string();
    }
    if low.contains("youtube") {
        return "YouTube".to_string();
    }
    if low.contains("potplayer") {
        return "PotPlayer".to_string();
    }
    if low.contains("mpv") {
        return "mpv".to_string();
    }

    // Fallback: take filename / last segment without .exe or package hash
    let clean = raw
        .rsplit(['\\', '/', '!'])
        .next()
        .unwrap_or(raw)
        .split('_')
        .next()
        .unwrap_or(raw)
        .trim_end_matches(".exe")
        .trim_end_matches(".EXE")
        .trim();
    if clean.is_empty() {
        "Pemutar Musik".to_string()
    } else {
        clean.to_string()
    }
}

/// Returns `true` if a playing Windows SMTC session should trigger character dancing.
/// Excludes voice/video meetings and calls while accepting Spotify, browsers, and media players.
pub fn should_dance_for_session(source_app_raw: &str, title: &str, artist: &str) -> bool {
    let app = source_app_raw.to_ascii_lowercase();
    let combined = format!(
        "{} {} {}",
        app,
        title.to_ascii_lowercase(),
        artist.to_ascii_lowercase()
    );

    // Block dedicated call/meeting apps & conference tabs
    const BLOCKED_APPS: &[&str] = &[
        "zoom.exe",
        "zoomworkspaces",
        "ms-teams",
        "msteams",
        "teams.exe",
        "webex",
        "skype",
        "whatsapp",
        "facetime",
    ];
    if BLOCKED_APPS.iter().any(|b| app.contains(b)) {
        return false;
    }

    const BLOCKED_CALL_KEYWORDS: &[&str] = &[
        "google meet",
        "meet.google.com",
        "zoom meeting",
        "microsoft teams",
        "whatsapp call",
        "voice call",
        "video call",
        "panggilan suara",
        "panggilan video",
        "slack huddle",
    ];
    if BLOCKED_CALL_KEYWORDS.iter().any(|kw| combined.contains(kw)) {
        return false;
    }

    // Discord voice channels shouldn't dance, but embedded videos/music still can
    if app.contains("discord")
        && (combined.contains("voice") || combined.contains("call") || combined.contains("huddle"))
    {
        return false;
    }

    true
}

/// Maps smoothed audio peak (0.0..=1.0) into a pleasant CSS dance tempo multiplier (0.88..=1.32).
pub fn compute_tempo_scale(smoothed_peak: f32) -> f32 {
    let clamped = smoothed_peak.clamp(0.0, 1.0);
    // Gentle nonlinear response so quiet songs sway smoothly and energetic beats bounce faster
    let energy = clamped.sqrt();
    (0.88 + energy * 0.44).clamp(0.88, 1.32)
}

/* ============================================================================
 * Native Windows SMTC + WASAPI Audio Meter Polling
 * ============================================================================ */

#[cfg(windows)]
fn query_smtc_playing_session(
    manager: &windows::Media::Control::GlobalSystemMediaTransportControlsSessionManager,
) -> Option<ActiveMediaSession> {
    use windows::Media::Control::GlobalSystemMediaTransportControlsSessionPlaybackStatus;

    let mut fallback_match: Option<ActiveMediaSession> = None;

    if let Ok(sessions) = manager.GetSessions() {
        let count = sessions.Size().unwrap_or(0);
        for idx in 0..count {
            let Ok(session) = sessions.GetAt(idx) else {
                continue;
            };
            let Ok(info) = session.GetPlaybackInfo() else {
                continue;
            };
            let Ok(status) = info.PlaybackStatus() else {
                continue;
            };
            if status != GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing {
                continue;
            }

            let source_raw = session
                .SourceAppUserModelId()
                .map(|s| s.to_string_lossy())
                .unwrap_or_default();

            let (title, artist) = session
                .TryGetMediaPropertiesAsync()
                .ok()
                .and_then(|op| op.get().ok())
                .map(|props| {
                    let t = props
                        .Title()
                        .map(|s| s.to_string_lossy().trim().to_string())
                        .unwrap_or_default();
                    let a = props
                        .Artist()
                        .map(|s| s.to_string_lossy().trim().to_string())
                        .unwrap_or_default();
                    (t, a)
                })
                .unwrap_or_default();

            if !should_dance_for_session(&source_raw, &title, &artist) {
                continue;
            }

            let label = prettify_source_app(&source_raw);
            let item = ActiveMediaSession {
                playing: true,
                title,
                artist,
                source_app_raw: source_raw.clone(),
                source_app_label: label,
            };

            // Prioritize dedicated music apps (Spotify / Apple Music / VLC / etc.) over browser tabs
            let low = source_raw.to_ascii_lowercase();
            let is_dedicated_music = low.contains("spotify")
                || low.contains("applemusic")
                || low.contains("zunemusic")
                || low.contains("vlc")
                || low.contains("foobar")
                || low.contains("musicbee")
                || low.contains("aimp")
                || low.contains("tidal")
                || low.contains("deezer");
            if is_dedicated_music {
                return Some(item);
            }
            if fallback_match.is_none() {
                fallback_match = Some(item);
            }
        }
    }

    fallback_match
}

#[cfg(windows)]
fn read_wasapi_audio_peak_and_mute(
    enumerator: &windows::Win32::Media::Audio::IMMDeviceEnumerator,
) -> (f32, bool) {
    use windows::Win32::Media::Audio::Endpoints::{IAudioEndpointVolume, IAudioMeterInformation};
    use windows::Win32::Media::Audio::{eMultimedia, eRender, DEVICE_STATE_ACTIVE};
    use windows::Win32::System::Com::CLSCTX_ALL;

    let mut default_muted = false;
    let mut max_peak: f32 = 0.0;

    unsafe {
        if let Ok(default_dev) = enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia) {
            if let Ok(vol) = default_dev.Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None) {
                default_muted = vol.GetMute().map(|b| b.as_bool()).unwrap_or(false);
            }
            if !default_muted {
                if let Ok(meter) = default_dev.Activate::<IAudioMeterInformation>(CLSCTX_ALL, None)
                {
                    if let Ok(p) = meter.GetPeakValue() {
                        if p.is_finite() {
                            max_peak = max_peak.max(p.clamp(0.0, 1.0));
                        }
                    }
                }
            }
        }

        // Also check all active render endpoints so virtual routers (e.g. FxSound -> Realtek)
        // still report real audible peaks even if the virtual endpoint meter stays 0.
        if !default_muted && max_peak < 0.003 {
            if let Ok(coll) = enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE) {
                let count = coll.GetCount().unwrap_or(0);
                for i in 0..count {
                    let Ok(dev) = coll.Item(i) else {
                        continue;
                    };
                    let muted = dev
                        .Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None)
                        .ok()
                        .and_then(|v| v.GetMute().ok())
                        .map(|b| b.as_bool())
                        .unwrap_or(false);
                    if muted {
                        continue;
                    }
                    if let Ok(meter) = dev.Activate::<IAudioMeterInformation>(CLSCTX_ALL, None) {
                        if let Ok(p) = meter.GetPeakValue() {
                            if p.is_finite() {
                                max_peak = max_peak.max(p.clamp(0.0, 1.0));
                            }
                        }
                    }
                }
            }
        }
    }

    (max_peak, default_muted)
}

#[cfg(windows)]
fn monitor_loop(ctrl: Arc<MediaDanceController>) {
    use windows::Media::Control::GlobalSystemMediaTransportControlsSessionManager;
    use windows::Win32::Media::Audio::{IMMDeviceEnumerator, MMDeviceEnumerator};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED,
    };

    let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };

    let enumerator: Option<IMMDeviceEnumerator> =
        unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok() };

    let mut smtc_manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
        .ok()
        .and_then(|op| op.get().ok());

    let mut smoothed_peak: f32 = 0.0;
    let mut last_audible_at: Option<Instant> = None;
    let mut last_emitted = ctrl.get_state();
    let mut idle_ticks: u32 = 0;

    loop {
        if !ctrl.is_enabled() {
            smoothed_peak = 0.0;
            last_audible_at = None;
            std::thread::sleep(Duration::from_millis(1200));
            continue;
        }

        // Lazily retry acquiring SMTC manager if Windows shell wasn't ready at early boot
        if smtc_manager.is_none() && idle_ticks % 10 == 0 {
            smtc_manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
                .ok()
                .and_then(|op| op.get().ok());
        }
        idle_ticks = idle_ticks.wrapping_add(1);

        let active_session = smtc_manager
            .as_ref()
            .and_then(query_smtc_playing_session);

        let (raw_peak, muted) = enumerator
            .as_ref()
            .map(read_wasapi_audio_peak_and_mute)
            .unwrap_or((0.0, false));

        if raw_peak > 0.003 && !muted {
            last_audible_at = Some(Instant::now());
        }

        // Smooth audio energy so animation speed transitions feel organic (not jittery)
        smoothed_peak = smoothed_peak * 0.55 + raw_peak * 0.45;

        // 2.6s holdover during quiet song intros/transitions so dance doesn't stutter
        let audible_recently = !muted
            && last_audible_at
                .map(|t| t.elapsed() < Duration::from_millis(2600))
                .unwrap_or(false);

        let next = if let Some(sess) = active_session {
            let dancing = audible_recently;
            let tempo_scale = if dancing {
                compute_tempo_scale(smoothed_peak)
            } else {
                1.0
            };
            MediaDanceState {
                enabled: true,
                dancing,
                playing: true,
                title: sess.title,
                artist: sess.artist,
                source_app: sess.source_app_label,
                peak: (smoothed_peak * 100.0).round() / 100.0,
                tempo_scale: (tempo_scale * 100.0).round() / 100.0,
            }
        } else {
            smoothed_peak *= 0.4;
            MediaDanceState {
                enabled: true,
                dancing: false,
                playing: false,
                title: String::new(),
                artist: String::new(),
                source_app: String::new(),
                peak: 0.0,
                tempo_scale: 1.0,
            }
        };

        let meaningful_change = next.enabled != last_emitted.enabled
            || next.dancing != last_emitted.dancing
            || next.playing != last_emitted.playing
            || next.title != last_emitted.title
            || next.artist != last_emitted.artist
            || next.source_app != last_emitted.source_app
            || (next.dancing && (next.tempo_scale - last_emitted.tempo_scale).abs() >= 0.07);

        if meaningful_change {
            if let Ok(mut guard) = ctrl.state.lock() {
                *guard = next.clone();
            }
            ctrl.emit_state(&next);
            last_emitted = next.clone();
        }

        let sleep_ms = if next.playing { 280 } else { 1200 };
        std::thread::sleep(Duration::from_millis(sleep_ms));
    }
}

#[cfg(not(windows))]
fn monitor_loop(_ctrl: Arc<MediaDanceController>) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verify_smart_media_filter_allows_music_and_blocks_calls() {
        assert!(should_dance_for_session(
            "Spotify.exe",
            "Bohemian Rhapsody",
            "Queen"
        ));
        assert!(should_dance_for_session(
            "MSEdge",
            "Lofi Hip Hop Radio - YouTube",
            "Lofi Girl"
        ));
        assert!(should_dance_for_session(
            "chrome.exe",
            "SoundCloud Mix",
            "DJ"
        ));
        assert!(should_dance_for_session("vlc.exe", "Track 01.flac", ""));

        assert!(!should_dance_for_session(
            "Zoom.exe",
            "Weekly Sync",
            ""
        ));
        assert!(!should_dance_for_session(
            "ms-teams.exe",
            "Standup",
            ""
        ));
        assert!(!should_dance_for_session(
            "chrome.exe",
            "Meet - abc-defg-hij - Google Meet",
            ""
        ));
        assert!(!should_dance_for_session(
            "WhatsApp.exe",
            "WhatsApp Call",
            ""
        ));
        assert!(!should_dance_for_session(
            "Discord.exe",
            "Voice Call - General",
            ""
        ));
    }

    #[test]
    fn verify_source_app_pretty_labels_and_tempo_scale() {
        assert_eq!(prettify_source_app("SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify"), "Spotify");
        assert_eq!(prettify_source_app("MSEdge"), "Edge");
        assert_eq!(prettify_source_app("chrome.exe"), "Chrome");
        assert_eq!(prettify_source_app("Microsoft.ZuneMusic_8wekyb3d8bbwe!App"), "Media Player");

        let quiet = compute_tempo_scale(0.02);
        let loud = compute_tempo_scale(0.85);
        assert!((0.88..=1.32).contains(&quiet));
        assert!((0.88..=1.32).contains(&loud));
        assert!(loud > quiet);
    }
}
