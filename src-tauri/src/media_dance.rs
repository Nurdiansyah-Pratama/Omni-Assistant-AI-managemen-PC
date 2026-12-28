//! Native Windows Beat-Aware Music Dance Detector (SMTC + 40 Hz WASAPI Onset/BPM DSP).
//!
//! - Uses Windows Global System Media Transport Controls (WinRT `Media_Control`) to read active
//!   playback state, track title, artist, and source app (Spotify, Chrome/Edge/Brave/Firefox, VLC, etc.).
//! - Samples WASAPI `IAudioMeterInformation` at ~40 Hz while music is playing (still < 0.1% CPU)
//!   across active non-muted render endpoints (works through FxSound -> Realtek).
//! - Measures real percussive beat onsets, inter-onset BPM, and dynamic punch (crest/flux) combined
//!   with track metadata hints to choose 1 of 5 distinct dance choreographies:
//!     * `mellow`  — slow, gentle sway for sad/ballad/acoustic/slow songs (56–78 BPM, low punch)
//!     * `chill`   — laid-back off-beat sway for reggae/lofi/jazz/keroncong/slow-jawa (74–98 BPM)
//!     * `pop`     — cheerful rhythmic bounce for pop/indie/rock (96–124 BPM)
//!     * `dangdut` — signature shoulder/hip sway + wave for dangdut/koplo/campursari/melayu (90–130 BPM)
//!     * `hype`    — fast energetic party jump for DJ/EDM/remix/breakbeat/funkot/phonk (122–158 BPM)

use std::collections::VecDeque;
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
    /// Real measured tempo in BPM (snapped to clean 4-BPM steps to avoid CSS animation stutter).
    pub bpm: u16,
    /// Active choreography style: "mellow" | "chill" | "pop" | "dangdut" | "hype"
    pub groove_style: String,
    /// Human-readable Indonesian label for tooltip/UI/chat
    pub groove_label: String,
    /// Relative movement intensity (0.35..=1.0)
    pub intensity: f32,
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
            bpm: 100,
            groove_style: "pop".to_string(),
            groove_label: "Groove Pop".to_string(),
            intensity: 0.65,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GrooveStyle {
    Mellow,
    Chill,
    Pop,
    Dangdut,
    Hype,
}

impl GrooveStyle {
    pub fn as_str(self) -> &'static str {
        match self {
            GrooveStyle::Mellow => "mellow",
            GrooveStyle::Chill => "chill",
            GrooveStyle::Pop => "pop",
            GrooveStyle::Dangdut => "dangdut",
            GrooveStyle::Hype => "hype",
        }
    }

    pub fn label_id(self) -> &'static str {
        match self {
            GrooveStyle::Mellow => "Ayunan Mellow",
            GrooveStyle::Chill => "Santai / Reggae",
            GrooveStyle::Pop => "Groove Pop",
            GrooveStyle::Dangdut => "Goyang Dangdut / Jawa",
            GrooveStyle::Hype => "DJ / Beat Kencang",
        }
    }

    pub fn default_bpm(self) -> f32 {
        match self {
            GrooveStyle::Mellow => 66.0,
            GrooveStyle::Chill => 84.0,
            GrooveStyle::Pop => 108.0,
            GrooveStyle::Dangdut => 104.0,
            GrooveStyle::Hype => 132.0,
        }
    }

    pub fn clamp_bpm(self, bpm: f32) -> f32 {
        match self {
            GrooveStyle::Mellow => bpm.clamp(56.0, 78.0),
            GrooveStyle::Chill => bpm.clamp(72.0, 98.0),
            GrooveStyle::Pop => bpm.clamp(94.0, 124.0),
            GrooveStyle::Dangdut => bpm.clamp(88.0, 130.0),
            GrooveStyle::Hype => bpm.clamp(122.0, 158.0),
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
 * Real-Time Onset / BPM / Dynamic Punch Audio Analyzer (Pure Rust DSP)
 * ============================================================================ */

pub struct BeatAnalyzer {
    /// Short-term sliding energy average (~0.75s window at 40Hz)
    avg_energy: f32,
    /// Previous sample peak for positive spectral/envelope flux
    prev_peak: f32,
    /// Smoothed percussive punch (0.0 = flat/ambient/ballad, 0.25+ = heavy kick drums)
    smoothed_punch: f32,
    /// Smoothed loudness level
    smoothed_level: f32,
    /// Recent onset timestamps in milliseconds
    onsets_ms: VecDeque<u64>,
    /// Last accepted beat onset timestamp in milliseconds
    last_onset_ms: Option<u64>,
    /// Current smoothed BPM estimate (None until >= 3 beats detected)
    estimated_bpm: Option<f32>,
}

impl Default for BeatAnalyzer {
    fn default() -> Self {
        Self::new()
    }
}

impl BeatAnalyzer {
    pub fn new() -> Self {
        Self {
            avg_energy: 0.0,
            prev_peak: 0.0,
            smoothed_punch: 0.0,
            smoothed_level: 0.0,
            onsets_ms: VecDeque::with_capacity(16),
            last_onset_ms: None,
            estimated_bpm: None,
        }
    }

    pub fn reset(&mut self) {
        self.avg_energy = 0.0;
        self.prev_peak = 0.0;
        self.smoothed_punch = 0.0;
        self.smoothed_level = 0.0;
        self.onsets_ms.clear();
        self.last_onset_ms = None;
        self.estimated_bpm = None;
    }

    /// Feed a WASAPI peak sample (0.0..=1.0) sampled at roughly 25ms (40Hz).
    pub fn push_sample(&mut self, peak: f32, now_ms: u64) {
        let p = peak.clamp(0.0, 1.0);
        if self.avg_energy <= 0.0001 {
            self.avg_energy = p;
        } else {
            self.avg_energy = self.avg_energy * 0.90 + p * 0.10;
        }
        self.smoothed_level = self.smoothed_level * 0.85 + p * 0.15;

        // Asymmetric attack/release envelope follower (fast attack captures drum kicks,
        // smooth release holds punch across inter-beat intervals while dropping fast on ballads)
        let rise = (p - self.prev_peak).max(0.0);
        let crest = (p - self.avg_energy).max(0.0);
        let instant_punch = (rise * 0.65 + crest * 0.85).min(1.0);
        if instant_punch > self.smoothed_punch {
            self.smoothed_punch = self.smoothed_punch * 0.58 + instant_punch * 0.42;
        } else {
            self.smoothed_punch = self.smoothed_punch * 0.980 + instant_punch * 0.020;
        }
        self.prev_peak = p;

        // Prune onsets older than 9 seconds
        while let Some(&front) = self.onsets_ms.front() {
            if now_ms.saturating_sub(front) > 9_000 {
                self.onsets_ms.pop_front();
            } else {
                break;
            }
        }

        // Dynamic onset threshold (minimum 260ms refractory period -> <= 230 BPM)
        let threshold = (self.avg_energy * 1.24 + 0.014).max(0.028);
        let refractory_ok = self
            .last_onset_ms
            .map(|t| now_ms.saturating_sub(t) >= 260)
            .unwrap_or(true);

        if refractory_ok && p > threshold && rise > 0.010 {
            self.last_onset_ms = Some(now_ms);
            self.onsets_ms.push_back(now_ms);
            while self.onsets_ms.len() > 14 {
                self.onsets_ms.pop_front();
            }
            self.recompute_bpm();
        }
    }

    fn recompute_bpm(&mut self) {
        if self.onsets_ms.len() < 3 {
            return;
        }
        let mut intervals: Vec<f32> = Vec::new();
        for pair in self.onsets_ms.as_slices().0.windows(2) {
            let dt = pair[1].saturating_sub(pair[0]) as f32;
            if (260.0..=1_400.0).contains(&dt) {
                intervals.push(dt);
            }
        }
        // Handle ring buffer wrap-around if slices split
        if !self.onsets_ms.as_slices().1.is_empty() {
            let all: Vec<u64> = self.onsets_ms.iter().copied().collect();
            intervals.clear();
            for pair in all.windows(2) {
                let dt = pair[1].saturating_sub(pair[0]) as f32;
                if (260.0..=1_400.0).contains(&dt) {
                    intervals.push(dt);
                }
            }
        }
        if intervals.len() < 2 {
            return;
        }
        intervals.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let median_dt = intervals[intervals.len() / 2];
        let mut raw_bpm = 60_000.0 / median_dt;

        // Fold double-time / half-time outliers gently into realistic musical range (56..=160)
        while raw_bpm > 164.0 {
            raw_bpm *= 0.5;
        }
        while raw_bpm < 54.0 {
            raw_bpm *= 2.0;
        }

        self.estimated_bpm = Some(match self.estimated_bpm {
            Some(prev) => prev * 0.72 + raw_bpm * 0.28,
            None => raw_bpm,
        });
    }

    pub fn estimated_bpm(&self) -> Option<f32> {
        self.estimated_bpm
    }

    pub fn punch(&self) -> f32 {
        self.smoothed_punch
    }

    pub fn level(&self) -> f32 {
        self.smoothed_level
    }

    pub fn recent_onset_count(&self) -> usize {
        self.onsets_ms.len()
    }
}

/* ============================================================================
 * Smart Groove Classifier (Metadata Hints + Live Audio BPM & Percussive Punch)
 * ============================================================================ */

pub fn detect_metadata_groove_hint(title: &str, artist: &str) -> Option<GrooveStyle> {
    let combined = format!(
        " {} {} ",
        title.to_ascii_lowercase(),
        artist.to_ascii_lowercase()
    );

    // 1. DJ / EDM / Remix / Breakbeat / Funkot / Phonk / Club
    const HYPE_CUES: &[&str] = &[
        " dj ",
        "(dj ",
        "dj.",
        "remix",
        "jedag",
        "funkot",
        "breakbeat",
        "edm",
        "hardstyle",
        "house mix",
        "club mix",
        "techno",
        "dubstep",
        "phonk",
        "bass boosted",
        "full bass",
        "slow bass",
        "elektro",
        "electro",
        "trance",
        "rave",
        "dnb",
        "drum & bass",
        "alan walker",
        "marshmello",
        "martin garrix",
        "skrillex",
        "tiesto",
        "david guetta",
        "calvin harris",
    ];
    if HYPE_CUES.iter().any(|c| combined.contains(c)) {
        return Some(GrooveStyle::Hype);
    }

    // 2. Dangdut / Koplo / Campursari / Jawa Goyang / Melayu
    const DANGDUT_CUES: &[&str] = &[
        "dangdut",
        "koplo",
        "campursari",
        "om adella",
        "new pallapa",
        "monata",
        "denny caknan",
        "happy asmara",
        "ndarboy",
        "guyon waton",
        "didi kempot",
        "gilga sahid",
        "aftershine",
        "tarling",
        "jaipong",
        "kendang",
        "gendang",
        "pantura",
        "ambyar",
        "kentrung",
        "difarina",
        "lala widy",
        "yeni inka",
        "niken salindry",
        "putri fedya",
        "viola arsa",
        "via vallen",
        "nella kharisma",
        "rhoma irama",
        "elvy sukaesih",
        "masdddho",
        "gildcoustic",
    ];
    if DANGDUT_CUES.iter().any(|c| combined.contains(c)) {
        // Distinguish slow sad Javanese/acoustic ballad vs rhythmic dangdut/koplo via audio later;
        // default metadata hint is Dangdut (downgraded to Mellow if audio punch is very flat!)
        return Some(GrooveStyle::Dangdut);
    }

    // 3. Reggae / Ska / Dub / Lofi / Chill / Jazz / Keroncong / Gamelan
    const CHILL_CUES: &[&str] = &[
        "reggae",
        "ska ",
        " ska",
        "dub ",
        "rasta",
        "bob marley",
        "tony q",
        "steven & coconut",
        "shaggydog",
        "tipe-x",
        "lofi",
        "lo-fi",
        "chillhop",
        "chillout",
        "jazz",
        "bossa nova",
        "bossanova",
        "keroncong",
        "gamelan",
        "langgam",
        "santai",
        "r&b",
        "neo soul",
    ];
    if CHILL_CUES.iter().any(|c| combined.contains(c)) {
        return Some(GrooveStyle::Chill);
    }

    // 4. Mellow / Sedih / Galau / Ballad / Piano / Slow Acoustic
    const MELLOW_CUES: &[&str] = &[
        "mellow",
        "galau",
        "sedih",
        "ballad",
        "sad ",
        " sad",
        "piano version",
        "acoustic",
        "akustik",
        "unplugged",
        "slowed",
        "lullaby",
        "sleep music",
        "relaxing",
        "syahdu",
        "sendu",
        "sepi",
        "patah hati",
        "mahalini",
        "lyodra",
        "tiara andini",
        "tulus",
        "fiersa besari",
        "nadin amizah",
        "pamungkas",
        "sal priadi",
        "hindia",
        "bernadya",
        "adele",
        "sam smith",
        "billie eilish",
    ];
    if MELLOW_CUES.iter().any(|c| combined.contains(c)) {
        return Some(GrooveStyle::Mellow);
    }

    None
}

/// Combines live measured BPM, percussive punch, onset density, and metadata hints to pick the
/// exact groove style, quantized BPM (multiple of 4), and movement intensity.
pub fn classify_groove(
    title: &str,
    artist: &str,
    measured_bpm: Option<f32>,
    punch: f32,
    level: f32,
    onset_count: usize,
) -> (GrooveStyle, u16, f32) {
    let hint = detect_metadata_groove_hint(title, artist);

    // Pure audio physics classification first
    let audio_style = if let Some(bpm) = measured_bpm {
        if bpm >= 124.0 && punch >= 0.16 && onset_count >= 5 {
            GrooveStyle::Hype
        } else if punch < 0.045 || (bpm < 78.0 && punch < 0.12) || onset_count <= 2 {
            GrooveStyle::Mellow
        } else if bpm < 96.0 && punch < 0.18 {
            GrooveStyle::Chill
        } else {
            GrooveStyle::Pop
        }
    } else {
        // Before 3 beats accumulate, rely on punch & level (gentle by default, never frantic)
        if punch >= 0.18 {
            GrooveStyle::Pop
        } else if punch >= 0.075 {
            GrooveStyle::Chill
        } else {
            GrooveStyle::Mellow
        }
    };

    // Blend metadata hint with real audio dynamics so a slow acoustic remix of a DJ song
    // or a slow sad Javanese ballad still stays gentle while upbeat dangdut/DJ gets full vibe!
    let style = match hint {
        Some(GrooveStyle::Hype) => {
            if punch < 0.04 && measured_bpm.is_some_and(|b| b < 85.0) {
                GrooveStyle::Chill
            } else {
                GrooveStyle::Hype
            }
        }
        Some(GrooveStyle::Dangdut) => {
            if punch < 0.038 && measured_bpm.is_some_and(|b| b < 78.0) {
                GrooveStyle::Mellow
            } else {
                GrooveStyle::Dangdut
            }
        }
        Some(GrooveStyle::Chill) => {
            if measured_bpm.is_some_and(|b| b >= 132.0) && punch >= 0.22 {
                GrooveStyle::Hype
            } else {
                GrooveStyle::Chill
            }
        }
        Some(GrooveStyle::Mellow) => {
            if measured_bpm.is_some_and(|b| b >= 126.0) && punch >= 0.20 {
                GrooveStyle::Pop
            } else {
                GrooveStyle::Mellow
            }
        }
        _ => audio_style,
    };

    let raw_bpm = measured_bpm.unwrap_or_else(|| style.default_bpm());
    let clamped_bpm = style.clamp_bpm(raw_bpm);
    // Snap to 4-BPM increments so CSS animation duration stays rock-solid without micro-resets
    let quantized_bpm = ((clamped_bpm / 4.0).round() as u16) * 4;
    let bpm = quantized_bpm.clamp(56, 160);

    let base_intensity = match style {
        GrooveStyle::Mellow => 0.38,
        GrooveStyle::Chill => 0.56,
        GrooveStyle::Pop => 0.74,
        GrooveStyle::Dangdut => 0.80,
        GrooveStyle::Hype => 0.96,
    };
    let energy_boost = (level.clamp(0.0, 1.0).sqrt() * 0.14 + punch.clamp(0.0, 0.35) * 0.45).min(0.22);
    let intensity = ((base_intensity + energy_boost).clamp(0.35, 1.0) * 100.0).round() / 100.0;

    (style, bpm, intensity)
}

/* ============================================================================
 * Smart Media Filter (Spotify + Web Players + Local Players; Skip Meetings/Calls)
 * ============================================================================ */

#[derive(Debug, Clone, Default)]
pub struct ActiveMediaSession {
    pub title: String,
    pub artist: String,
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

    if app.contains("discord")
        && (combined.contains("voice") || combined.contains("call") || combined.contains("huddle"))
    {
        return false;
    }

    true
}

/// Maps BPM into a backward-compatible CSS tempo multiplier relative to 108 BPM.
pub fn compute_tempo_scale(bpm: u16) -> f32 {
    ((bpm as f32) / 108.0).clamp(0.55, 1.50)
}

/* ============================================================================
 * Native Windows SMTC + High-Rate WASAPI Audio Meter Polling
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
                title,
                artist,
                source_app_label: label,
            };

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

        // Check all active render endpoints so virtual enhancers (FxSound -> Realtek) report true peak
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

    let started = Instant::now();
    let mut analyzer = BeatAnalyzer::new();
    let mut last_audible_at: Option<Instant> = None;
    let mut last_emitted = ctrl.get_state();
    let mut last_track_key = String::new();
    let mut cached_session: Option<ActiveMediaSession> = None;
    let mut last_smtc_poll = Instant::now() - Duration::from_secs(5);
    let mut active_style = GrooveStyle::Pop;
    let mut candidate_style: Option<(GrooveStyle, Instant)> = None;
    let mut idle_ticks: u32 = 0;

    loop {
        if !ctrl.is_enabled() {
            analyzer.reset();
            last_audible_at = None;
            cached_session = None;
            std::thread::sleep(Duration::from_millis(1200));
            continue;
        }

        if smtc_manager.is_none() && idle_ticks % 10 == 0 {
            smtc_manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
                .ok()
                .and_then(|op| op.get().ok());
        }
        idle_ticks = idle_ticks.wrapping_add(1);

        // Query SMTC every ~450ms when playing (or every ~1200ms when idle) to keep WinRT overhead tiny
        let smtc_interval = if cached_session.is_some() {
            Duration::from_millis(450)
        } else {
            Duration::from_millis(1100)
        };
        if last_smtc_poll.elapsed() >= smtc_interval {
            cached_session = smtc_manager
                .as_ref()
                .and_then(query_smtc_playing_session);
            last_smtc_poll = Instant::now();
        }

        let (raw_peak, muted) = enumerator
            .as_ref()
            .map(read_wasapi_audio_peak_and_mute)
            .unwrap_or((0.0, false));

        if raw_peak > 0.003 && !muted {
            last_audible_at = Some(Instant::now());
        }

        let now_ms = started.elapsed().as_millis() as u64;
        if let Some(ref sess) = cached_session {
            let track_key = format!("{}|{}|{}", sess.title, sess.artist, sess.source_app_label);
            if track_key != last_track_key {
                // New song started -> reset beat history so previous song's BPM doesn't bleed over!
                analyzer.reset();
                candidate_style = None;
                active_style = detect_metadata_groove_hint(&sess.title, &sess.artist)
                    .unwrap_or(GrooveStyle::Chill);
                last_track_key = track_key;
            }

            if !muted {
                analyzer.push_sample(raw_peak, now_ms);
            }

            let audible_recently = !muted
                && last_audible_at
                    .map(|t| t.elapsed() < Duration::from_millis(2600))
                    .unwrap_or(false);

            let (raw_style, bpm, intensity) = classify_groove(
                &sess.title,
                &sess.artist,
                analyzer.estimated_bpm(),
                analyzer.punch(),
                analyzer.level(),
                analyzer.recent_onset_count(),
            );

            // 2.0-second hysteresis on style changes so a 1-second drum fill never jitters the dance
            if raw_style != active_style {
                match candidate_style {
                    Some((cand, since)) if cand == raw_style => {
                        if since.elapsed() >= Duration::from_millis(2000) {
                            active_style = raw_style;
                            candidate_style = None;
                        }
                    }
                    _ => {
                        candidate_style = Some((raw_style, Instant::now()));
                    }
                }
            } else {
                candidate_style = None;
            }

            let clamped_bpm = ((active_style.clamp_bpm(bpm as f32) / 4.0).round() as u16) * 4;
            let tempo_scale = (compute_tempo_scale(clamped_bpm) * 100.0).round() / 100.0;

            let next = MediaDanceState {
                enabled: true,
                dancing: audible_recently,
                playing: true,
                title: sess.title.clone(),
                artist: sess.artist.clone(),
                source_app: sess.source_app_label.clone(),
                peak: (analyzer.level() * 100.0).round() / 100.0,
                tempo_scale,
                bpm: clamped_bpm,
                groove_style: active_style.as_str().to_string(),
                groove_label: active_style.label_id().to_string(),
                intensity,
            };

            let meaningful_change = next.enabled != last_emitted.enabled
                || next.dancing != last_emitted.dancing
                || next.playing != last_emitted.playing
                || next.title != last_emitted.title
                || next.artist != last_emitted.artist
                || next.source_app != last_emitted.source_app
                || next.groove_style != last_emitted.groove_style
                || next.bpm.abs_diff(last_emitted.bpm) >= 8;

            if meaningful_change {
                if let Ok(mut guard) = ctrl.state.lock() {
                    *guard = next.clone();
                }
                ctrl.emit_state(&next);
                last_emitted = next;
            }

            // 40 Hz audio sampling while music is playing for accurate beat onset detection
            std::thread::sleep(Duration::from_millis(25));
        } else {
            analyzer.reset();
            last_track_key.clear();
            candidate_style = None;
            let next = MediaDanceState {
                enabled: true,
                dancing: false,
                playing: false,
                title: String::new(),
                artist: String::new(),
                source_app: String::new(),
                peak: 0.0,
                tempo_scale: 1.0,
                bpm: 100,
                groove_style: "pop".to_string(),
                groove_label: "Groove Pop".to_string(),
                intensity: 0.65,
            };
            if next.dancing != last_emitted.dancing
                || next.playing != last_emitted.playing
                || next.enabled != last_emitted.enabled
            {
                if let Ok(mut guard) = ctrl.state.lock() {
                    *guard = next.clone();
                }
                ctrl.emit_state(&next);
                last_emitted = next;
            }
            // Ultra-low-power 1.1s sleep when no music is playing
            std::thread::sleep(Duration::from_millis(1100));
        }
    }
}

#[cfg(not(windows))]
fn monitor_loop(_ctrl: Arc<MediaDanceController>) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verify_smart_media_filter_allows_music_and_blocks_calls() {
        assert!(should_dance_for_session("Spotify.exe", "Bohemian Rhapsody", "Queen"));
        assert!(should_dance_for_session("MSEdge", "Lofi Hip Hop Radio - YouTube", "Lofi Girl"));
        assert!(should_dance_for_session("chrome.exe", "SoundCloud Mix", "DJ"));
        assert!(should_dance_for_session("vlc.exe", "Track 01.flac", ""));

        assert!(!should_dance_for_session("Zoom.exe", "Weekly Sync", ""));
        assert!(!should_dance_for_session("ms-teams.exe", "Standup", ""));
        assert!(!should_dance_for_session("chrome.exe", "Meet - abc-defg-hij - Google Meet", ""));
        assert!(!should_dance_for_session("WhatsApp.exe", "WhatsApp Call", ""));
        assert!(!should_dance_for_session("Discord.exe", "Voice Call - General", ""));
    }

    #[test]
    fn verify_beat_analyzer_estimates_dj_vs_mellow_bpm() {
        // Simulate 136 BPM DJ kick drums (every ~441ms at 25ms sampling)
        let mut dj = BeatAnalyzer::new();
        for tick in 0..240u64 {
            let t = tick * 25;
            let phase = t % 441;
            let peak = if phase < 30 { 0.82 } else if phase < 75 { 0.35 } else { 0.14 };
            dj.push_sample(peak, t);
        }
        let dj_bpm = dj.estimated_bpm().expect("DJ BPM should be detected");
        assert!(
            (126.0..=146.0).contains(&dj_bpm),
            "expected ~136 BPM for DJ kick pattern, got {dj_bpm}"
        );
        assert!(dj.punch() > 0.18, "DJ should have high percussive punch, got {}", dj.punch());

        // Simulate smooth mellow/sad vocal ballad (soft continuous volume, ~68 BPM gentle swells)
        let mut mellow = BeatAnalyzer::new();
        for tick in 0..240u64 {
            let t = tick * 25;
            let phase = (t as f32) / 880.0 * std::f32::consts::TAU;
            let peak = 0.22 + 0.04 * phase.sin();
            mellow.push_sample(peak, t);
        }
        assert!(
            mellow.punch() < 0.045,
            "mellow ballad should have very low punch, got {}",
            mellow.punch()
        );
    }

    #[test]
    fn verify_groove_classification_across_genres() {
        // DJ / EDM track -> hype fast
        let (s_dj, bpm_dj, int_dj) = classify_groove("DJ Jedag Jedug Full Bass Remix", "DJ Opus", Some(136.0), 0.20, 0.72, 10);
        assert_eq!(s_dj, GrooveStyle::Hype);
        assert!(bpm_dj >= 124);
        assert!(int_dj >= 0.9);

        // Sad / Mellow ballad -> mellow slow gentle
        let (s_mel, bpm_mel, int_mel) = classify_groove("Sial (Acoustic)", "Mahalini", Some(68.0), 0.02, 0.28, 2);
        assert_eq!(s_mel, GrooveStyle::Mellow);
        assert!(bpm_mel <= 76);
        assert!(int_mel < 0.55);

        // Reggae -> chill sway
        let (s_reg, bpm_reg, _) = classify_groove("Welcome To My Paradise (Reggae)", "Steven & Coconut Treez", Some(86.0), 0.07, 0.45, 7);
        assert_eq!(s_reg, GrooveStyle::Chill);
        assert!((72..=96).contains(&bpm_reg));

        // Dangdut / Jawa Koplo -> dangdut groove
        let (s_dgd, bpm_dgd, _) = classify_groove("Tamu Undangan", "Putri Fedya", Some(102.0), 0.10, 0.55, 8);
        assert_eq!(s_dgd, GrooveStyle::Dangdut);
        assert!((88..=128).contains(&bpm_dgd));

        // Unknown pop song at 112 BPM -> pop groove
        let (s_pop, bpm_pop, _) = classify_groove("Random Upbeat Song", "Indie Band", Some(112.0), 0.11, 0.50, 9);
        assert_eq!(s_pop, GrooveStyle::Pop);
        assert!((104..=120).contains(&bpm_pop));

        // Unknown slow song with flat punch -> auto-detected as mellow without any metadata!
        let (s_unk_sad, bpm_unk_sad, _) = classify_groove("Untitled Track", "Unknown Artist", Some(66.0), 0.018, 0.24, 1);
        assert_eq!(s_unk_sad, GrooveStyle::Mellow);
        assert!(bpm_unk_sad <= 76);
    }

    #[test]
    fn verify_source_app_pretty_labels_and_tempo_scale() {
        assert_eq!(prettify_source_app("SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify"), "Spotify");
        assert_eq!(prettify_source_app("MSEdge"), "Edge");
        assert_eq!(prettify_source_app("chrome.exe"), "Chrome");
        assert_eq!(prettify_source_app("Microsoft.ZuneMusic_8wekyb3d8bbwe!App"), "Media Player");

        let slow = compute_tempo_scale(64);
        let fast = compute_tempo_scale(136);
        assert!(fast > slow);
    }
}
