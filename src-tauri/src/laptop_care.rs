//! Native Rust Laptop Care & Hardware Health Engine (`laptop-care.json` compatible).
//! Tracks thermal history (idle avg, peak, hot spikes), battery wear health (cached 6h),
//! physical SSD/disk health + volumes (native `sysinfo`), 5 maintenance schedules,
//! proactive Indonesian hardware care tips, and curated thermal/battery guides.

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::hardware::VolumeSpaceItem;
use crate::settings::user_data_dir;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BatteryHealthInfo {
    pub battery_name: Option<String>,
    pub manufacturer: Option<String>,
    pub chemistry: Option<String>,
    pub design_capacity_mwh: Option<u64>,
    pub full_charge_capacity_mwh: Option<u64>,
    pub health_percent: Option<u32>,
    pub cycle_count: Option<u32>,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageDriveHealth {
    pub name: String,
    pub media_type: String,
    pub health_status: String,
    pub operational_status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThermalHealthStats {
    pub idle_temp_avg_c: Option<f64>,
    pub peak_temp_c: Option<f64>,
    pub hot_spikes_count: u32,
    pub sample_count: u32,
    pub last_temp_c: Option<f64>,
    pub dust_or_paste_suspected: bool,
    pub thermal_diagnosis: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MaintenanceTaskState {
    pub id: String,
    pub title: String,
    pub description: String,
    pub interval_days: i64,
    pub last_done_at: Option<String>,
    pub days_since_last: Option<i64>,
    pub days_remaining: Option<i64>,
    pub status: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CareTip {
    pub id: String,
    pub category: String,
    pub severity: String,
    pub title: String,
    pub summary: String,
    pub details: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareCareGuide {
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub bullets: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaptopHealthReport {
    pub overall_score: u32,
    pub grade: String,
    pub battery_health: BatteryHealthInfo,
    pub drives: Vec<StorageDriveHealth>,
    pub volumes: Vec<VolumeSpaceItem>,
    pub thermal: ThermalHealthStats,
    pub maintenance: Vec<MaintenanceTaskState>,
    pub active_tips: Vec<CareTip>,
    pub guides: Vec<HardwareCareGuide>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct StoredThermal {
    #[serde(default)]
    idle_temp_sum: f64,
    #[serde(default)]
    idle_temp_count: u32,
    #[serde(default)]
    peak_temp_c: Option<f64>,
    #[serde(default)]
    hot_spikes_count: u32,
    #[serde(default)]
    sample_count: u32,
    #[serde(default)]
    last_temp_c: Option<f64>,
    #[serde(default)]
    last_hot_spike_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredCareState {
    #[serde(default = "default_iso_now")]
    first_tracked_at: String,
    #[serde(default)]
    maintenance_last_done: HashMap<String, String>,
    #[serde(default)]
    maintenance_notes: HashMap<String, String>,
    #[serde(default)]
    thermal: StoredThermal,
    #[serde(default)]
    last_advisory_at: HashMap<String, i64>,
    #[serde(default)]
    cached_battery: Option<BatteryHealthInfo>,
    #[serde(default)]
    cached_drives: Option<Vec<StorageDriveHealth>>,
}

fn default_iso_now() -> String {
    Utc::now().to_rfc3339()
}

impl Default for StoredCareState {
    fn default() -> Self {
        Self {
            first_tracked_at: Utc::now().to_rfc3339(),
            maintenance_last_done: HashMap::new(),
            maintenance_notes: HashMap::new(),
            thermal: StoredThermal::default(),
            last_advisory_at: HashMap::new(),
            cached_battery: None,
            cached_drives: None,
        }
    }
}

fn care_file_path() -> PathBuf {
    user_data_dir().join("laptop-care.json")
}

struct MaintDef {
    id: &'static str,
    title: &'static str,
    description: &'static str,
    interval_days: i64,
}

const MAINT_DEFS: &[MaintDef] = &[
    MaintDef {
        id: "fan_cleaning",
        title: "Bersihkan Kipas & Ventilasi Heatsink",
        description: "Buang debu di bilah kipas & sirip radiator agar aliran udara lancar dan suhu tetap dingin.",
        interval_days: 120,
    },
    MaintDef {
        id: "thermal_paste",
        title: "Ganti Thermal Paste & Cek Thermal Pad",
        description: "Perbarui pasta CPU/GPU (rekomendasi: Honeywell PTM7950 / Arctic MX-6 / Noctua NT-H2) & cek thermal pad/putty VRM.",
        interval_days: 365,
    },
    MaintDef {
        id: "storage_cleanup",
        title: "Bersihkan File Temp & Cek Startup",
        description: "Hapus sampah %TEMP%, cek startup apps, dan pastikan sisa disk C: minimal 15-20%.",
        interval_days: 30,
    },
    MaintDef {
        id: "system_updates",
        title: "Cek Update BIOS MyASUS, Driver & Windows",
        description: "Pastikan firmware thermal ASUS, driver GPU/chipset, dan patch keamanan Windows terbaru.",
        interval_days: 60,
    },
    MaintDef {
        id: "battery_care",
        title: "Tinjau Kesehatan Baterai & Mode Cas",
        description: "Jaga mode Balanced (80%) / Lifespan (60%) saat tercolok lama agar kapasitas sel Li-Ion tetap awet.",
        interval_days: 90,
    },
];

fn hardware_care_guides() -> Vec<HardwareCareGuide> {
    vec![
        HardwareCareGuide {
            id: "paste".to_string(),
            title: "Rekomendasi Thermal Paste & Phase-Change Pad Laptop".to_string(),
            subtitle: "Laptop memakai bare-die (tanpa IHS), pilih yang tahan pump-out & non-konduktif.".to_string(),
            bullets: vec![
                "Honeywell PTM7950 (Phase-Change Pad — Terbaik untuk Laptop): Performa mendekati liquid metal, TIDAK pump-out, non-konduktif, awet 2–3+ tahun.".to_string(),
                "Arctic MX-6 / Noctua NT-H2: Viskositas tinggi (kental), non-konduktif, aman & tahan lama (12–18 bulan) untuk harian maupun gaming.".to_string(),
                "Thermal Grizzly Duronaut / Kryonaut: Konduktivitas sangat tinggi (Duronaut jauh lebih tahan pump-out di laptop).".to_string(),
                "Keamanan: Hindari Liquid Metal kecuali bawaan pabrik/teknisi ahli karena bersifat konduktif listrik.".to_string(),
            ],
        },
        HardwareCareGuide {
            id: "pads".to_string(),
            title: "Rekomendasi Thermal Pad & Thermal Putty (VRM / VRAM)".to_string(),
            subtitle: "Pastikan ketebalan pas agar heatsink tetap menempel rapat ke die CPU/GPU.".to_string(),
            bullets: vec![
                "Thermal Putty — Upsiren UTP-8 atau UX Pro Ultra (Paling Aman): Otomatis mengikuti ketebalan celah VRM/VRAM sehingga heatsink tidak menggantung.".to_string(),
                "Thermal Pad Lembaran — Gelid GP-Extreme, Thermalright Odyssey, atau Arctic TP-3: Ukur ketebalan asli (0,5 / 1,0 / 1,5 mm).".to_string(),
                "Tips bongkar: Foto posisi pad lama sebelum melepas heatsink dan bersihkan sisa pasta memakai IPA 90–99%.".to_string(),
            ],
        },
        HardwareCareGuide {
            id: "fan".to_string(),
            title: "Cara Aman Bersihkan Kipas & Sirip Heatsink".to_string(),
            subtitle: "Jadwal ideal tiap 3–6 bulan (lebih cepat di ruangan berdebu).".to_string(),
            bullets: vec![
                "Matikan total laptop (Shut Down) dan cabut adaptor charger sebelum membersihkan.".to_string(),
                "WAJIB tahan bilah kipas dengan jari/tusuk gigi saat meniup memakai compressed air agar tidak merusak bearing & memicu back-EMF.".to_string(),
                "Bersihkan gumpalan debu tipis di bagian dalam sirip radiator (heatsink fin) dekat lubang pembuangan udara.".to_string(),
                "Gunakan laptop di permukaan datar & keras (atau cooling stand) agar intake bawah tidak terhalang.".to_string(),
            ],
        },
        HardwareCareGuide {
            id: "battery_ssd".to_string(),
            title: "Perawatan Baterai & SSD NVMe agar Awet Bertahun-tahun".to_string(),
            subtitle: "Kombinasi otomatisasi Omni + kebiasaan harian memperpanjang umur komponen 2–3×.".to_string(),
            bullets: vec![
                "Baterai: Aktifkan Balanced Mode (80%) saat sering tercolok/kerja berat, atau Maximum Lifespan (60%) jika selalu di meja.".to_string(),
                "Hindari membiarkan baterai habis 0% berulang kali atau cas 100% sambil suhu mesin >85°C.".to_string(),
                "SSD NVMe (mis. Samsung 990 EVO Plus): Sisakan minimal 15–20% ruang kosong di partisi agar wear-leveling & SLC cache tetap optimal.".to_string(),
                "Rutin jalankan pembersihan %TEMP% dan periksa aplikasi Startup dari panel PC Omni.".to_string(),
            ],
        },
    ]
}

fn run_hidden_powershell(script: &str) -> Option<String> {
    let mut cmd = Command::new("powershell.exe");
    cmd.args([
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        script,
    ]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (!s.is_empty()).then_some(s)
}

fn extract_xml_tag(block: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = block.find(&open)? + open.len();
    let end = block[start..].find(&close)? + start;
    let val = block[start..end].trim();
    (!val.is_empty()).then(|| val.to_string())
}

fn query_battery_health_live() -> BatteryHealthInfo {
    let tmp_xml = std::env::temp_dir().join(format!(
        "omni-bat-health-{}-{}.xml",
        std::process::id(),
        Utc::now().timestamp_millis()
    ));

    let mut cmd = Command::new("powercfg.exe");
    cmd.args([
        "/batteryreport",
        "/xml",
        "/output",
        &tmp_xml.to_string_lossy(),
    ]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }

    let ok = cmd.output().map(|o| o.status.success()).unwrap_or(false);
    let xml_opt = if ok && tmp_xml.exists() {
        fs::read_to_string(&tmp_xml).ok()
    } else {
        None
    };
    let _ = fs::remove_file(&tmp_xml);

    if let Some(xml) = xml_opt {
        if let Some(b_start) = xml.find("<Battery") {
            if let Some(b_end_rel) = xml[b_start..].find("</Battery>") {
                let block = &xml[b_start..b_start + b_end_rel];
                let design = extract_xml_tag(block, "DesignCapacity")
                    .and_then(|s| s.parse::<u64>().ok())
                    .filter(|&v| v > 0);
                let full = extract_xml_tag(block, "FullChargeCapacity")
                    .and_then(|s| s.parse::<u64>().ok())
                    .filter(|&v| v > 0);
                let cycle = extract_xml_tag(block, "CycleCount")
                    .and_then(|s| s.parse::<u32>().ok())
                    .filter(|&v| v > 0);
                let health_pct = design.zip(full).map(|(d, f)| {
                    (((f as f64 / d as f64) * 100.0).round() as u32).min(100)
                });
                return BatteryHealthInfo {
                    battery_name: extract_xml_tag(block, "Id").or_else(|| Some("ASUS Battery".to_string())),
                    manufacturer: extract_xml_tag(block, "Manufacturer").or_else(|| Some("ASUSTeK".to_string())),
                    chemistry: extract_xml_tag(block, "Chemistry").or_else(|| Some("Li-Ion".to_string())),
                    design_capacity_mwh: design,
                    full_charge_capacity_mwh: full,
                    health_percent: health_pct,
                    cycle_count: cycle,
                    source: "Windows Battery Report".to_string(),
                };
            }
        }
    }

    BatteryHealthInfo {
        battery_name: Some("ASUS Vivobook Battery".to_string()),
        manufacturer: Some("ASUSTeK".to_string()),
        chemistry: Some("Li-Ion".to_string()),
        design_capacity_mwh: None,
        full_charge_capacity_mwh: None,
        health_percent: None,
        cycle_count: None,
        source: "Native Rust Telemetry".to_string(),
    }
}

fn query_physical_drives_live() -> Vec<StorageDriveHealth> {
    let ps = r#"
$ErrorActionPreference='SilentlyContinue'
$disks = @(Get-PhysicalDisk | Select-Object @{n='name';e={[string]$_.FriendlyName}}, @{n='mediaType';e={[string]$_.MediaType}}, @{n='healthStatus';e={[string]$_.HealthStatus}}, @{n='operationalStatus';e={[string]$_.OperationalStatus}})
if ($disks.Count -eq 0) { '[]' } else { $disks | ConvertTo-Json -Depth 3 -Compress }
"#;
    if let Some(raw) = run_hidden_powershell(ps) {
        if let Ok(list) = serde_json::from_str::<Vec<StorageDriveHealth>>(&raw) {
            return list;
        }
        if let Ok(single) = serde_json::from_str::<StorageDriveHealth>(&raw) {
            return vec![single];
        }
    }
    Vec::new()
}

pub struct LaptopCareEngine {
    state: StoredCareState,
    dirty: bool,
    last_save: Instant,
    last_battery_probe: Option<Instant>,
    last_drives_probe: Option<Instant>,
}

impl LaptopCareEngine {
    pub fn new() -> Self {
        let state = fs::read_to_string(care_file_path())
            .ok()
            .and_then(|s| serde_json::from_str::<StoredCareState>(&s).ok())
            .unwrap_or_default();
        Self {
            state,
            dirty: false,
            last_save: Instant::now(),
            last_battery_probe: None,
            last_drives_probe: None,
        }
    }

    pub fn save_if_needed(&mut self, force: bool) {
        if !force && (!self.dirty || self.last_save.elapsed() < Duration::from_secs(180)) {
            return;
        }
        if let Ok(json) = serde_json::to_string_pretty(&self.state) {
            let _ = fs::write(care_file_path(), json);
        }
        self.dirty = false;
        self.last_save = Instant::now();
    }

    pub fn record_thermal_sample(&mut self, temp_c: Option<f64>, cpu_load_pct: Option<f64>) {
        let Some(t) = temp_c else {
            return;
        };
        if !(15.0..=115.0).contains(&t) {
            return;
        }
        let th = &mut self.state.thermal;
        th.sample_count = th.sample_count.saturating_add(1);
        th.last_temp_c = Some(t);
        th.peak_temp_c = Some(th.peak_temp_c.map_or(t, |p| p.max(t)));

        if cpu_load_pct.is_some_and(|c| c < 25.0) {
            th.idle_temp_sum += t;
            th.idle_temp_count = th.idle_temp_count.saturating_add(1);
            // Keep rolling window bounded
            if th.idle_temp_count > 500 {
                th.idle_temp_sum *= 0.5;
                th.idle_temp_count /= 2;
            }
        }
        if t >= 90.0 {
            th.hot_spikes_count = th.hot_spikes_count.saturating_add(1);
            th.last_hot_spike_at = Some(Utc::now().to_rfc3339());
        }
        self.dirty = true;
        self.save_if_needed(false);
    }

    pub fn mark_maintenance_done(&mut self, item_id: &str, note: Option<String>) {
        let now = Utc::now().to_rfc3339();
        self.state.maintenance_last_done.insert(item_id.to_string(), now);
        if let Some(n) = note.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
            self.state.maintenance_notes.insert(item_id.to_string(), n);
        }
        if item_id == "fan_cleaning" || item_id == "thermal_paste" {
            self.state.thermal.hot_spikes_count = 0;
            self.state.thermal.idle_temp_sum = 0.0;
            self.state.thermal.idle_temp_count = 0;
        }
        self.dirty = true;
        self.save_if_needed(true);
    }

    pub fn build_report(
        &mut self,
        volumes: Vec<VolumeSpaceItem>,
        current_temp: Option<f64>,
        force_probe: bool,
    ) -> LaptopHealthReport {
        // Refresh cached Battery Health every 6 hours (or when forced / never cached)
        let need_bat = force_probe
            || self.state.cached_battery.is_none()
            || self
                .last_battery_probe
                .is_none_or(|t| t.elapsed() > Duration::from_secs(6 * 3600));
        if need_bat {
            let live = query_battery_health_live();
            if live.design_capacity_mwh.is_some() || self.state.cached_battery.is_none() {
                self.state.cached_battery = Some(live);
                self.dirty = true;
            }
            self.last_battery_probe = Some(Instant::now());
        }

        // Refresh Physical Drives every 10 minutes (or when forced / never cached)
        let need_drives = force_probe
            || self.state.cached_drives.is_none()
            || self
                .last_drives_probe
                .is_none_or(|t| t.elapsed() > Duration::from_secs(600));
        if need_drives {
            let live = query_physical_drives_live();
            if !live.is_empty() || self.state.cached_drives.is_none() {
                self.state.cached_drives = Some(live);
                self.dirty = true;
            }
            self.last_drives_probe = Some(Instant::now());
        }
        self.save_if_needed(false);

        let battery_health = self.state.cached_battery.clone().unwrap_or_default();
        let drives = self.state.cached_drives.clone().unwrap_or_default();

        // Thermal stats
        let th = &self.state.thermal;
        let idle_avg = if th.idle_temp_count > 0 {
            Some((th.idle_temp_sum / th.idle_temp_count as f64 * 10.0).round() / 10.0)
        } else {
            current_temp
        };
        let last_temp = current_temp.or(th.last_temp_c);
        let peak_temp = match (th.peak_temp_c, current_temp) {
            (Some(p), Some(c)) => Some(p.max(c)),
            (Some(p), None) => Some(p),
            (None, Some(c)) => Some(c),
            _ => None,
        };
        let dust_suspected = idle_avg.is_some_and(|a| a >= 65.0) || th.hot_spikes_count >= 5;
        let thermal_diagnosis = if dust_suspected {
            format!(
                "Suhu idle tinggi ({:.0}°C) atau sering menyentuh >=90°C ({}×). Disarankan cek debu kipas & kondisi thermal paste.",
                idle_avg.unwrap_or(0.0),
                th.hot_spikes_count
            )
        } else if let Some(t) = last_temp {
            format!("Suhu EC ASUS stabil di {t:.0}°C (normal & sehat).")
        } else {
            "Sensor suhu EC ASUS dipantau otomatis secara berkala.".to_string()
        };

        let thermal = ThermalHealthStats {
            idle_temp_avg_c: idle_avg,
            peak_temp_c: peak_temp,
            hot_spikes_count: th.hot_spikes_count,
            sample_count: th.sample_count.max(if last_temp.is_some() { 1 } else { 0 }),
            last_temp_c: last_temp,
            dust_or_paste_suspected: dust_suspected,
            thermal_diagnosis,
        };

        // Maintenance items
        let now = Utc::now();
        let first_tracked = DateTime::parse_from_rfc3339(&self.state.first_tracked_at)
            .map(|d| d.with_timezone(&Utc))
            .unwrap_or(now);

        let mut maintenance = Vec::with_capacity(MAINT_DEFS.len());
        let mut due_count = 0u32;
        for def in MAINT_DEFS {
            let last_done_str = self.state.maintenance_last_done.get(def.id).cloned();
            let ref_date = last_done_str
                .as_deref()
                .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                .map(|d| d.with_timezone(&Utc))
                .unwrap_or(first_tracked);
            let days_since = (now - ref_date).num_days().max(0);
            let days_rem = def.interval_days - days_since;

            let (status, reason) = if (def.id == "fan_cleaning" || def.id == "thermal_paste") && dust_suspected {
                due_count += 1;
                (
                    "urgent".to_string(),
                    "Terdeteksi indikasi suhu tinggi — prioritaskan pengecekan heatsink & pasta.".to_string(),
                )
            } else if last_done_str.is_none() {
                (
                    "ok".to_string(),
                    format!("Belum pernah dicatat. Jadwal rutin tiap {} hari.", def.interval_days),
                )
            } else if days_rem <= 0 {
                due_count += 1;
                (
                    "due".to_string(),
                    format!("Sudah lewat {} hari dari jadwal {} hari.", -days_rem, def.interval_days),
                )
            } else if days_rem <= 14 {
                (
                    "due_soon".to_string(),
                    format!("Segera jatuh tempo dalam {days_rem} hari."),
                )
            } else {
                (
                    "ok".to_string(),
                    format!("Aman — jadwal berikutnya dalam {days_rem} hari."),
                )
            };

            maintenance.push(MaintenanceTaskState {
                id: def.id.to_string(),
                title: def.title.to_string(),
                description: def.description.to_string(),
                interval_days: def.interval_days,
                last_done_at: last_done_str,
                days_since_last: if self.state.maintenance_last_done.contains_key(def.id) {
                    Some(days_since)
                } else {
                    None
                },
                days_remaining: Some(days_rem),
                status,
                reason,
            });
        }

        // Dynamic Tips + Health Score
        let mut score: i32 = 100;
        let mut active_tips = Vec::new();

        if let Some(hp) = battery_health.health_percent {
            if hp < 75 {
                score -= 18;
                active_tips.push(CareTip {
                    id: "battery-wear".to_string(),
                    category: "battery".to_string(),
                    severity: "warn".to_string(),
                    title: format!("Kesehatan Baterai {hp}%"),
                    summary: "Kapasitas penuh baterai sudah turun cukup banyak.".to_string(),
                    details: "Aktifkan Balanced (80%) atau Maximum Lifespan (60%) agar sel Li-Ion tidak cepat drop lebih jauh.".to_string(),
                });
            } else if hp < 88 {
                score -= 6;
                active_tips.push(CareTip {
                    id: "battery-preserve".to_string(),
                    category: "battery".to_string(),
                    severity: "info".to_string(),
                    title: format!("Kesehatan Baterai Baik ({hp}%)"),
                    summary: "Pertahankan limit cas 80% / 60% saat bekerja di meja.".to_string(),
                    details: "Sinkronisasi Omni ↔ G-Helper ↔ MyASUS menjaga batas pengisian langsung via ASUS ATKACPI.".to_string(),
                });
            }
        }

        for v in &volumes {
            if (v.free_percent as f64) < 15.0 {
                score -= 12;
                active_tips.push(CareTip {
                    id: format!("vol-low-{}", v.drive),
                    category: "storage".to_string(),
                    severity: "action".to_string(),
                    title: format!("Ruang Drive {} Tinggal {:.1} GB ({:.0}%)", v.drive, v.free_gb, v.free_percent),
                    summary: "SSD NVMe butuh minimal 15% ruang kosong untuk SLC cache & wear-leveling.".to_string(),
                    details: "Gunakan tombol Bersihkan %TEMP% di Task Manager Omni atau hapus file besar tak terpakai.".to_string(),
                });
            }
        }

        for d in &drives {
            if !d.health_status.eq_ignore_ascii_case("Healthy") && !d.health_status.is_empty() {
                score -= 20;
                active_tips.push(CareTip {
                    id: format!("drive-health-{}", d.name),
                    category: "storage".to_string(),
                    severity: "action".to_string(),
                    title: format!("Peringatan Drive: {}", d.name),
                    summary: format!("Status kesehatan drive: {}. Segera backup data penting!", d.health_status),
                    details: "Periksa SMART drive menggunakan CrystalDiskInfo atau diagnostik vendor SSD.".to_string(),
                });
            }
        }

        if dust_suspected {
            score -= 15;
            active_tips.push(CareTip {
                id: "thermal-dust".to_string(),
                category: "thermal".to_string(),
                severity: "warn".to_string(),
                title: "Suhu Laptop Mulai Naik".to_string(),
                summary: "Pertimbangkan membersihkan sirip kipas & cek thermal paste (PTM7950 / MX-6).".to_string(),
                details: "Lihat tab Panduan untuk langkah aman pembersihan kipas tanpa merusak bearing.".to_string(),
            });
        }

        score -= (due_count as i32) * 4;
        let overall_score = score.clamp(35, 100) as u32;
        let grade = match overall_score {
            88..=100 => "Prima",
            75..=87 => "Baik",
            60..=74 => "Perlu Perhatian",
            _ => "Butuh Perawatan",
        }
        .to_string();

        if active_tips.is_empty() {
            active_tips.push(CareTip {
                id: "all-healthy".to_string(),
                category: "general".to_string(),
                severity: "info".to_string(),
                title: "Laptop Dalam Kondisi Prima".to_string(),
                summary: "Suhu, penyimpanan, dan proteksi baterai berjalan optimal di Omni Rust Core.".to_string(),
                details: "Tetap aktifkan Auto OLED 60/120 Hz & Sync G-Helper untuk efisiensi daya maksimal.".to_string(),
            });
        }

        LaptopHealthReport {
            overall_score,
            grade,
            battery_health,
            drives,
            volumes,
            thermal,
            maintenance,
            active_tips,
            guides: hardware_care_guides(),
            updated_at: now.to_rfc3339(),
        }
    }
}
