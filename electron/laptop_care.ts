import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { getUserDataPath, readJsonFile, writeJsonFile } from "./config";

const execFileAsync = promisify(execFile);
const POWERSHELL = path.join(
  process.env.WINDIR ?? "C:\\Windows",
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);

export type MaintenanceItemId =
  | "fan_cleaning"
  | "thermal_paste"
  | "battery_care"
  | "storage_cleanup"
  | "system_updates";

export interface BatteryHealthInfo {
  batteryName: string | null;
  manufacturer: string | null;
  chemistry: string | null;
  designCapacityMwh: number | null;
  fullChargeCapacityMwh: number | null;
  healthPercent: number | null;
  cycleCount: number | null;
  source: string;
}

export interface StorageDriveHealth {
  name: string;
  mediaType: string;
  healthStatus: string;
  operationalStatus: string;
}

export interface VolumeSpaceInfo {
  drive: string;
  freeGb: number;
  totalGb: number;
  freePercent: number;
}

export interface ThermalHealthStats {
  idleTempAvgC: number | null;
  peakTempC: number | null;
  hotSpikesCount: number;
  sampleCount: number;
  lastTempC: number | null;
  dustOrPasteSuspected: boolean;
  thermalDiagnosis: string;
}

export interface MaintenanceTaskState {
  id: MaintenanceItemId;
  title: string;
  description: string;
  intervalDays: number;
  lastDoneAt: string | null;
  daysSinceLast: number | null;
  daysRemaining: number | null;
  status: "ok" | "due_soon" | "due" | "urgent";
  reason: string;
}

export interface CareTip {
  id: string;
  category: "thermal" | "fan" | "paste" | "battery" | "storage" | "general";
  severity: "info" | "warn" | "action";
  title: string;
  summary: string;
  details: string;
}

export interface HardwareCareGuide {
  id: "fan" | "paste" | "pads" | "battery_ssd";
  title: string;
  subtitle: string;
  bullets: string[];
}

export interface LaptopHealthReport {
  overallScore: number;
  grade: "Prima" | "Baik" | "Perlu Perhatian" | "Butuh Perawatan";
  batteryHealth: BatteryHealthInfo;
  drives: StorageDriveHealth[];
  volumes: VolumeSpaceInfo[];
  thermal: ThermalHealthStats;
  maintenance: MaintenanceTaskState[];
  activeTips: CareTip[];
  guides: HardwareCareGuide[];
  updatedAt: string;
}

interface StoredCareState {
  firstTrackedAt: string;
  maintenanceLastDone: Partial<Record<MaintenanceItemId, string>>;
  maintenanceNotes: Partial<Record<MaintenanceItemId, string>>;
  thermal: {
    idleTempSum: number;
    idleTempCount: number;
    peakTempC: number | null;
    hotSpikesCount: number;
    sampleCount: number;
    lastTempC: number | null;
    lastHotSpikeAt: string | null;
  };
  lastAdvisoryAt: Record<string, number>;
}

const CARE_FILE_NAME = "laptop-care.json";
const BATTERY_CACHE_MS = 6 * 60 * 60 * 1000; // 6 jam (battery wear berubah sangat lambat)
const STORAGE_CACHE_MS = 10 * 60 * 1000; // 10 menit
const ADVISORY_COOLDOWN_MS = 20 * 60 * 60 * 1000; // maks 1x per 20 jam per kategori

export const HARDWARE_CARE_GUIDES: HardwareCareGuide[] = [
  {
    id: "paste",
    title: "Rekomendasi Thermal Paste & Phase-Change Pad Laptop",
    subtitle: "Laptop memakai bare-die (tanpa IHS), jadi pilih yang tahan pump-out & non-konduktif.",
    bullets: [
      "Honeywell PTM7950 (Phase-Change Pad — Terbaik untuk Laptop): Performa mendekati liquid metal, TIDAK pump-out, aman non-konduktif, awet 2–3+ tahun tanpa sering bongkar ulang.",
      "Arctic MX-6 / Noctua NT-H2: Pasta berviskositas tinggi (kental), non-konduktif, aman & tahan lama (12–18 bulan) untuk kerja harian maupun gaming.",
      "Thermal Grizzly Duronaut / Kryonaut: Konduktivitas sangat tinggi (Duronaut jauh lebih tahan pump-out di laptop; Kryonaut kurang cocok jika sering >85°C terus-menerus karena lebih cepat mengering).",
      "Keamanan: Hindari Liquid Metal kecuali bawaan pabrik/teknisi ahli karena bersifat konduktif listrik dan berisiko korsleting jika merembes.",
    ],
  },
  {
    id: "pads",
    title: "Rekomendasi Thermal Pad & Thermal Putty (VRM / VRAM)",
    subtitle: "Pastikan ketebalan pas agar heatsink tetap menempel rapat ke die CPU/GPU.",
    bullets: [
      "Thermal Putty — Upsiren UTP-8 atau UX Pro Ultra (Paling Aman untuk Laptop): Otomatis mengikuti ketebalan asli celah VRM/VRAM sehingga tidak menyebabkan heatsink menggantung (bad mount).",
      "Thermal Pad Lembaran — Gelid GP-Extreme, Thermalright Odyssey, atau Arctic TP-3: Bagus jika Anda mengukur persis ketebalan bawaan pabrik (umumnya 0,5 mm / 1,0 mm / 1,5 mm).",
      "Tips bongkar: Foto posisi & ketebalan thermal pad lama sebelum melepas heatsink, dan bersihkan sisa pasta lama memakai Isopropyl Alcohol (IPA) 90–99% + kain microfiber/kapas bebas serat.",
    ],
  },
  {
    id: "fan",
    title: "Cara Aman Bersihkan Kipas & Sirip Heatsink",
    subtitle: "Jadwal ideal tiap 3–6 bulan (lebih cepat jika sering dipakai di ruangan berdebu).",
    bullets: [
      "Matikan total laptop (Shut Down), cabut adaptor charger, lalu buka penutup bawah jika nyaman membongkar — atau tiup dari ventilasi secara hati-hati.",
      "WAJIB tahan bilah kipas dengan jari atau tusuk gigi saat meniup memakai compressed air / kuas antistatis. Jangan biarkan kipas berputar kencang saat ditiup karena bisa merusak bearing & memicu arus balik (back-EMF).",
      "Bersihkan gumpalan debu yang sering membentuk 'karpet tipis' di bagian dalam sirip radiator (heatsink fin) dekat lubang pembuangan udara.",
      "Selalu gunakan laptop di permukaan datar & keras (atau pakai cooling stand) agar lubang intake udara bawah tidak tertutup kain/kasur.",
    ],
  },
  {
    id: "battery_ssd",
    title: "Perawatan Baterai & SSD NVMe agar Awet Bertahun-tahun",
    subtitle: "Kombinasi otomatisasi Omni + kebiasaan harian memperpanjang umur komponen 2–3×.",
    bullets: [
      "Baterai: Aktifkan Proteksi Baterai Otomatis Omni ke Balanced Mode (80%) saat sering dicolok atau main game/kerja berat, atau Maximum Lifespan (60%) jika hampir selalu tercolok di meja.",
      "Hindari membiarkan baterai habis 0% berulang kali dan hindari mengisi 100% sambil suhu mesin >85°C (panas + tegangan penuh mempercepat degradasi sel Li-Ion).",
      "SSD NVMe (mis. Samsung 990 EVO Plus): Sisakan minimal 15–20% ruang kosong di partisi agar wear-leveling & SLC cache tetap optimal dan suhu controller SSD tetap rendah.",
      "Sistem: Biarkan Omni memantau Task Manager & gunakan Microsoft PC Manager (dengan izin Anda) secara berkala untuk menghapus file temp dan menonaktifkan startup tidak penting.",
    ],
  },
];

const MAINTENANCE_DEFINITIONS: Array<{
  id: MaintenanceItemId;
  title: string;
  description: string;
  intervalDays: number;
}> = [
  {
    id: "fan_cleaning",
    title: "Bersihkan Kipas & Ventilasi Heatsink",
    description:
      "Buang debu di bilah kipas & sirip radiator agar aliran udara lancar dan suhu tetap dingin.",
    intervalDays: 120,
  },
  {
    id: "thermal_paste",
    title: "Ganti Thermal Paste & Cek Thermal Pad",
    description:
      "Perbarui pasta CPU/GPU (rekomendasi: Honeywell PTM7950 / Arctic MX-6 / Noctua NT-H2) & cek thermal pad/putty VRM.",
    intervalDays: 365,
  },
  {
    id: "storage_cleanup",
    title: "Bersihkan File Temp & Cek Startup",
    description:
      "Hapus sampah %TEMP%, cek startup apps, dan pastikan sisa disk C: minimal 15–20% (via PC Manager + izin Anda).",
    intervalDays: 30,
  },
  {
    id: "system_updates",
    title: "Cek Update BIOS MyASUS, Driver & Windows",
    description:
      "Pastikan firmware thermal ASUS, driver GPU/chipset, dan patch keamanan Windows terbaru.",
    intervalDays: 60,
  },
  {
    id: "battery_care",
    title: "Tinjau Kesehatan Baterai & Mode Cas",
    description:
      "Jaga mode Balanced (80%) / Lifespan (60%) saat tercolok lama agar kapasitas sel Li-Ion tetap awet.",
    intervalDays: 90,
  },
];

let cachedState: StoredCareState | null = null;
let stateDirty = false;
let lastStateSaveAt = 0;

let cachedBatteryHealth: BatteryHealthInfo | null = null;
let lastBatteryHealthAt = 0;
let pendingBatteryRead: Promise<BatteryHealthInfo> | null = null;

let cachedStorage: { drives: StorageDriveHealth[]; volumes: VolumeSpaceInfo[] } | null =
  null;
let lastStorageAt = 0;
let pendingStorageRead: Promise<{
  drives: StorageDriveHealth[];
  volumes: VolumeSpaceInfo[];
}> | null = null;

function createDefaultState(): StoredCareState {
  return {
    firstTrackedAt: new Date().toISOString(),
    maintenanceLastDone: {},
    maintenanceNotes: {},
    thermal: {
      idleTempSum: 0,
      idleTempCount: 0,
      peakTempC: null,
      hotSpikesCount: 0,
      sampleCount: 0,
      lastTempC: null,
      lastHotSpikeAt: null,
    },
    lastAdvisoryAt: {},
  };
}

function getCareState(): StoredCareState {
  if (cachedState) return cachedState;
  const loaded = readJsonFile<Partial<StoredCareState>>(
    getUserDataPath(CARE_FILE_NAME),
    {},
  );
  const def = createDefaultState();
  cachedState = {
    firstTrackedAt:
      typeof loaded.firstTrackedAt === "string"
        ? loaded.firstTrackedAt
        : def.firstTrackedAt,
    maintenanceLastDone: loaded.maintenanceLastDone ?? {},
    maintenanceNotes: loaded.maintenanceNotes ?? {},
    thermal: {
      ...def.thermal,
      ...(loaded.thermal ?? {}),
    },
    lastAdvisoryAt: loaded.lastAdvisoryAt ?? {},
  };
  return cachedState;
}

function persistCareState(force = false) {
  if (!cachedState) return;
  const now = Date.now();
  if (!force && (!stateDirty || now - lastStateSaveAt < 5 * 60 * 1000)) {
    return;
  }
  try {
    writeJsonFile(getUserDataPath(CARE_FILE_NAME), cachedState);
    stateDirty = false;
    lastStateSaveAt = now;
  } catch {
    // Never crash on care persistence error
  }
}

export function flushLaptopCareSync() {
  persistCareState(true);
}

async function runPowerShell(script: string, timeoutMs = 12_000) {
  const { stdout } = await execFileAsync(
    POWERSHELL,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
    {
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
    },
  );
  return stdout.trim();
}

async function readBatteryHealth(force = false): Promise<BatteryHealthInfo> {
  const now = Date.now();
  if (!force && cachedBatteryHealth && now - lastBatteryHealthAt < BATTERY_CACHE_MS) {
    return cachedBatteryHealth;
  }
  if (pendingBatteryRead) return pendingBatteryRead;

  pendingBatteryRead = (async () => {
    const tmpXml = path.join(
      os.tmpdir(),
      `omni-bat-health-${process.pid}-${Date.now()}.xml`,
    );
    try {
      await execFileAsync(
        "powercfg.exe",
        ["/batteryreport", "/xml", "/output", tmpXml],
        { windowsHide: true, timeout: 10_000 },
      );

      if (fs.existsSync(tmpXml)) {
        const xml = fs.readFileSync(tmpXml, "utf8");
        const batMatch = xml.match(/<Battery\b[^>]*>([\s\S]*?)<\/Battery>/i);
        const block = batMatch?.[1] ?? "";
        const pick = (tag: string) => {
          const m = block.match(new RegExp(`<${tag}>([^<]*)</${tag}>`, "i"));
          return m?.[1]?.trim() || null;
        };
        const design = Number(pick("DesignCapacity"));
        const full = Number(pick("FullChargeCapacity"));
        const cycleRaw = Number(pick("CycleCount"));
        const designCapacityMwh = Number.isFinite(design) && design > 0 ? design : null;
        const fullChargeCapacityMwh = Number.isFinite(full) && full > 0 ? full : null;
        const healthPercent =
          designCapacityMwh && fullChargeCapacityMwh
            ? Math.min(100, Math.round((fullChargeCapacityMwh / designCapacityMwh) * 100))
            : null;

        const info: BatteryHealthInfo = {
          batteryName: pick("Id"),
          manufacturer: pick("Manufacturer"),
          chemistry: pick("Chemistry"),
          designCapacityMwh,
          fullChargeCapacityMwh,
          healthPercent,
          cycleCount: Number.isFinite(cycleRaw) && cycleRaw > 0 ? cycleRaw : null,
          source: "Windows Battery Report",
        };
        cachedBatteryHealth = info;
        lastBatteryHealthAt = Date.now();
        return info;
      }
    } catch {
      // Fallback gracefully on desktop PCs without batteries
    } finally {
      try {
        if (fs.existsSync(tmpXml)) fs.unlinkSync(tmpXml);
      } catch {}
    }

    const fallback: BatteryHealthInfo = {
      batteryName: null,
      manufacturer: null,
      chemistry: null,
      designCapacityMwh: null,
      fullChargeCapacityMwh: null,
      healthPercent: null,
      cycleCount: null,
      source: "Tidak terbaca",
    };
    cachedBatteryHealth = fallback;
    lastBatteryHealthAt = Date.now();
    return fallback;
  })();

  try {
    return await pendingBatteryRead;
  } finally {
    pendingBatteryRead = null;
  }
}

async function readStorageHealth(force = false): Promise<{
  drives: StorageDriveHealth[];
  volumes: VolumeSpaceInfo[];
}> {
  const now = Date.now();
  if (!force && cachedStorage && now - lastStorageAt < STORAGE_CACHE_MS) {
    return cachedStorage;
  }
  if (pendingStorageRead) return pendingStorageRead;

  pendingStorageRead = (async () => {
    try {
      const script = `
        $drives = @(try {
          Get-PhysicalDisk -ErrorAction Stop | Select-Object @{n='name';e={$_.FriendlyName}}, @{n='mediaType';e={[string]$_.MediaType}}, @{n='healthStatus';e={[string]$_.HealthStatus}}, @{n='operationalStatus';e={[string]$_.OperationalStatus}}
        } catch { @() })
        $vols = @(Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | Select-Object @{n='drive';e={$_.DeviceID}}, @{n='freeGb';e={[math]::Round($_.FreeSpace/1GB, 1)}}, @{n='totalGb';e={[math]::Round($_.Size/1GB, 1)}}, @{n='freePercent';e={if($_.Size -gt 0){[math]::Round(($_.FreeSpace/$_.Size)*100)}else{0}}})
        [pscustomobject]@{ drives = $drives; volumes = $vols } | ConvertTo-Json -Depth 4 -Compress
      `;
      const raw = await runPowerShell(script, 10_000);
      const parsed = JSON.parse(raw) as {
        drives?: StorageDriveHealth | StorageDriveHealth[];
        volumes?: VolumeSpaceInfo | VolumeSpaceInfo[];
      };
      const drives = Array.isArray(parsed.drives)
        ? parsed.drives
        : parsed.drives
          ? [parsed.drives]
          : [];
      const volumes = Array.isArray(parsed.volumes)
        ? parsed.volumes
        : parsed.volumes
          ? [parsed.volumes]
          : [];
      cachedStorage = { drives, volumes };
      lastStorageAt = Date.now();
      return cachedStorage;
    } catch {
      return cachedStorage ?? { drives: [], volumes: [] };
    }
  })();

  try {
    return await pendingStorageRead;
  } finally {
    pendingStorageRead = null;
  }
}

function buildThermalStats(state: StoredCareState): ThermalHealthStats {
  const t = state.thermal;
  const idleTempAvgC =
    t.idleTempCount > 0
      ? Math.round((t.idleTempSum / t.idleTempCount) * 10) / 10
      : null;

  const highIdle = idleTempAvgC !== null && idleTempAvgC >= 58;
  const frequentHotSpikes = t.hotSpikesCount >= 5;
  const extremePeak = (t.peakTempC ?? 0) >= 92;
  const dustOrPasteSuspected = highIdle || (frequentHotSpikes && extremePeak);

  let thermalDiagnosis =
    "Suhu mesin sehat & terkendali. Aliran udara kipas dan thermal paste masih bekerja baik.";
  if (t.sampleCount === 0) {
    thermalDiagnosis =
      "Sedang mengumpulkan riwayat suhu mesin. Jalankan LibreHardwareMonitor jika ingin pembacaan sensor CPU/SSD paling akurat.";
  } else if (highIdle && extremePeak) {
    thermalDiagnosis =
      "Suhu idle tinggi & sering menyentuh puncak panas (>=92°C) — indikasi kuat debu menumpuk di kipas/heatsink atau thermal paste mulai mengering.";
  } else if (highIdle) {
    thermalDiagnosis = `Suhu rata-rata idle cukup hangat (${idleTempAvgC}°C). Disarankan cek ventilasi bawah, bersihkan debu kipas, dan pastikan permukaan meja tidak menghalangi intake.`;
  } else if (frequentHotSpikes || extremePeak) {
    thermalDiagnosis = `Tercatat ${t.hotSpikesCount}× lonjakan suhu tinggi (puncak ${t.peakTempC?.toFixed(0) ?? "?"}°C). Pastikan mode kipas adaptif aktif & pertimbangkan cek pembersihan kipas / repaste PTM7950 atau MX-6.`;
  }

  return {
    idleTempAvgC,
    peakTempC: t.peakTempC,
    hotSpikesCount: t.hotSpikesCount,
    sampleCount: t.sampleCount,
    lastTempC: t.lastTempC,
    dustOrPasteSuspected,
    thermalDiagnosis,
  };
}

function buildMaintenanceSchedule(
  state: StoredCareState,
  thermal: ThermalHealthStats,
  volumes: VolumeSpaceInfo[],
): MaintenanceTaskState[] {
  const now = Date.now();
  const sysDrive =
    volumes.find((v) => v.drive.toUpperCase() === "C:") ?? volumes[0] ?? null;

  return MAINTENANCE_DEFINITIONS.map((def) => {
    const lastDoneAt = state.maintenanceLastDone[def.id] ?? null;
    const refTimestamp = lastDoneAt
      ? Date.parse(lastDoneAt)
      : Date.parse(state.firstTrackedAt);
    const daysSinceLast = Number.isFinite(refTimestamp)
      ? Math.max(0, Math.floor((now - refTimestamp) / (24 * 60 * 60 * 1000)))
      : 0;
    const daysRemaining = lastDoneAt ? def.intervalDays - daysSinceLast : null;

    let status: MaintenanceTaskState["status"] = "ok";
    let reason = lastDoneAt
      ? `Terakhir ${daysSinceLast} hari lalu (jadwal berikutnya ${Math.max(0, daysRemaining ?? 0)} hari lagi).`
      : `Belum pernah dicatat di Omni (interval anjuran setiap ${def.intervalDays} hari).`;

    if (def.id === "fan_cleaning" && thermal.dustOrPasteSuspected) {
      status = "urgent";
      reason =
        "Terdeteksi tren suhu mesin tinggi — disarankan segera bersihkan kipas & sirip heatsink.";
    } else if (
      def.id === "thermal_paste" &&
      thermal.dustOrPasteSuspected &&
      (thermal.peakTempC ?? 0) >= 92
    ) {
      status = "due";
      reason =
        "Suhu puncak >=92°C & suhu idle hangat — pertimbangkan ganti thermal paste (PTM7950 / MX-6 / NT-H2) & cek thermal pad.";
    } else if (
      def.id === "storage_cleanup" &&
      sysDrive &&
      (sysDrive.freePercent < 15 || sysDrive.freeGb < 25)
    ) {
      status = "urgent";
      reason = `Sisa ruang ${sysDrive.drive} hanya ${sysDrive.freeGb} GB (${sysDrive.freePercent}%) — SSD NVMe butuh >=15–20% kosong agar awet & cepat.`;
    } else if (daysRemaining !== null) {
      if (daysRemaining <= 0) {
        status = "due";
        reason = `Sudah melewati jadwal ${def.intervalDays} hari (${daysSinceLast} hari sejak perawatan terakhir).`;
      } else if (daysRemaining <= Math.max(7, Math.round(def.intervalDays * 0.15))) {
        status = "due_soon";
        reason = `Jadwal perawatan tinggal ${daysRemaining} hari lagi.`;
      }
    }

    return {
      id: def.id,
      title: def.title,
      description: def.description,
      intervalDays: def.intervalDays,
      lastDoneAt,
      daysSinceLast: lastDoneAt ? daysSinceLast : null,
      daysRemaining,
      status,
      reason,
    };
  });
}

function buildActiveTips(
  battery: BatteryHealthInfo,
  drives: StorageDriveHealth[],
  volumes: VolumeSpaceInfo[],
  thermal: ThermalHealthStats,
  maintenance: MaintenanceTaskState[],
): CareTip[] {
  const tips: CareTip[] = [];

  if (thermal.dustOrPasteSuspected) {
    tips.push({
      id: "tip-thermal-care",
      category: "paste",
      severity: "action",
      title: "Periksa Debu Kipas & Kondisi Thermal Paste",
      summary: thermal.thermalDiagnosis,
      details:
        "Bersihkan kipas & sirip heatsink (tahan bilah kipas saat meniup debu). Jika suhu tetap tinggi setelah dibersihkan, pertimbangkan repaste dengan Honeywell PTM7950 (paling awet & anti pump-out untuk laptop) atau Arctic MX-6 / Noctua NT-H2, serta thermal putty Upsiren UTP-8 untuk VRM/VRAM.",
    });
  }

  if (battery.healthPercent !== null) {
    if (battery.healthPercent < 80) {
      tips.push({
        id: "tip-battery-wear",
        category: "battery",
        severity: "warn",
        title: `Kesehatan Baterai ${battery.healthPercent}% — Aktifkan Proteksi Ketat`,
        summary: `Kapasitas penuh tersisa ${Math.round((battery.fullChargeCapacityMwh ?? 0) / 1000)} Wh dari desain ${Math.round((battery.designCapacityMwh ?? 0) / 1000)} Wh.`,
        details:
          "Gunakan mode Maximum Lifespan (60%) atau Balanced (80%) saat terus tercolok AC dan hindari suhu panas saat charging untuk memperlambat degradasi baterai.",
      });
    } else {
      tips.push({
        id: "tip-battery-good",
        category: "battery",
        severity: "info",
        title: `Baterai Prima (${battery.healthPercent}%) — Jaga dengan Balanced Mode`,
        summary: `Kapasitas saat ini sangat sehat (${((battery.fullChargeCapacityMwh ?? 0) / 1000).toFixed(1)} Wh).`,
        details:
          "Biarkan proteksi baterai otomatis Omni aktif (Balanced 80% saat penuh / kerja berat / gaming) agar kesehatan baterai tetap di atas 90% dalam jangka panjang.",
      });
    }
  }

  const unhealthyDrive = drives.find(
    (d) => d.healthStatus.toLowerCase() !== "healthy",
  );
  if (unhealthyDrive) {
    tips.push({
      id: "tip-drive-unhealthy",
      category: "storage",
      severity: "action",
      title: `Peringatan Kesehatan Disk: ${unhealthyDrive.name}`,
      summary: `Status disk: ${unhealthyDrive.healthStatus} (${unhealthyDrive.operationalStatus}).`,
      details:
        "Segera cadangkan data penting Anda dan cek S.M.A.R.T. lewat Samsung Magician / CrystalDiskInfo.",
    });
  }

  const tightVolume = volumes.find((v) => v.freePercent < 15 || v.freeGb < 25);
  if (tightVolume) {
    tips.push({
      id: "tip-volume-low",
      category: "storage",
      severity: "warn",
      title: `Ruang Disk ${tightVolume.drive} Menipis (${tightVolume.freeGb} GB / ${tightVolume.freePercent}%)`,
      summary:
        "SSD NVMe perlu ruang bebas minimal 15–20% agar wear-leveling & suhu tetap sehat.",
      details:
        "Gunakan tombol Cleanup / Microsoft PC Manager di Omni (dengan izin Anda) untuk menghapus file temp & aplikasi tidak terpakai.",
    });
  }

  for (const item of maintenance) {
    if (item.status === "due" || item.status === "urgent") {
      if (item.id === "fan_cleaning" && thermal.dustOrPasteSuspected) continue;
      tips.push({
        id: `tip-maint-${item.id}`,
        category:
          item.id === "fan_cleaning"
            ? "fan"
            : item.id === "thermal_paste"
              ? "paste"
              : item.id === "storage_cleanup"
                ? "storage"
                : "general",
        severity: item.status === "urgent" ? "action" : "warn",
        title: `Jadwal Perawatan: ${item.title}`,
        summary: item.reason,
        details: item.description,
      });
    }
  }

  if (tips.length < 2) {
    tips.push({
      id: "tip-routine-longevity",
      category: "fan",
      severity: "info",
      title: "Tips Awet Harian untuk Laptop Kerja & Gaming",
      summary:
        "Bersihkan debu kipas tiap 3–6 bulan, jaga ruang kosong SSD >=15%, dan gunakan PTM7950 / MX-6 saat jadwal repaste tahunan.",
      details:
        "Gunakan alas datar/stand laptop agar intake bawah lega dan biarkan Omni mengatur kipas & mode baterai otomatis sesuai beban.",
    });
  }

  return tips.slice(0, 5);
}

function computeOverallScore(
  battery: BatteryHealthInfo,
  drives: StorageDriveHealth[],
  volumes: VolumeSpaceInfo[],
  thermal: ThermalHealthStats,
  maintenance: MaintenanceTaskState[],
): { score: number; grade: LaptopHealthReport["grade"] } {
  let score = 100;

  if (battery.healthPercent !== null) {
    if (battery.healthPercent < 70) score -= 22;
    else if (battery.healthPercent < 80) score -= 12;
    else if (battery.healthPercent < 90) score -= 5;
  }

  if (drives.some((d) => d.healthStatus.toLowerCase() !== "healthy")) {
    score -= 30;
  }

  const sysVol =
    volumes.find((v) => v.drive.toUpperCase() === "C:") ?? volumes[0];
  if (sysVol) {
    if (sysVol.freePercent < 10 || sysVol.freeGb < 15) score -= 15;
    else if (sysVol.freePercent < 15 || sysVol.freeGb < 25) score -= 8;
  }

  if (thermal.dustOrPasteSuspected) score -= 14;
  else if ((thermal.peakTempC ?? 0) >= 90) score -= 6;

  const overdueCount = maintenance.filter(
    (m) => m.status === "due" || m.status === "urgent",
  ).length;
  score -= Math.min(16, overdueCount * 5);

  const clamped = Math.max(25, Math.min(100, Math.round(score)));
  const grade: LaptopHealthReport["grade"] =
    clamped >= 88
      ? "Prima"
      : clamped >= 74
        ? "Baik"
        : clamped >= 58
          ? "Perlu Perhatian"
          : "Butuh Perawatan";

  return { score: clamped, grade };
}

export async function getLaptopHealthReport(
  forceRefresh = false,
): Promise<LaptopHealthReport> {
  const state = getCareState();
  const [batteryHealth, storage] = await Promise.all([
    readBatteryHealth(forceRefresh),
    readStorageHealth(forceRefresh),
  ]);

  const thermal = buildThermalStats(state);
  const maintenance = buildMaintenanceSchedule(state, thermal, storage.volumes);
  const activeTips = buildActiveTips(
    batteryHealth,
    storage.drives,
    storage.volumes,
    thermal,
    maintenance,
  );
  const { score, grade } = computeOverallScore(
    batteryHealth,
    storage.drives,
    storage.volumes,
    thermal,
    maintenance,
  );

  return {
    overallScore: score,
    grade,
    batteryHealth,
    drives: storage.drives,
    volumes: storage.volumes,
    thermal,
    maintenance,
    activeTips,
    guides: HARDWARE_CARE_GUIDES,
    updatedAt: new Date().toISOString(),
  };
}

export async function markMaintenanceDone(
  itemId: MaintenanceItemId,
  note?: string,
): Promise<LaptopHealthReport> {
  const state = getCareState();
  const nowIso = new Date().toISOString();
  state.maintenanceLastDone[itemId] = nowIso;
  if (note?.trim()) {
    state.maintenanceNotes[itemId] = note.trim().slice(0, 200);
  }
  // Reset thermal spike suspicion cleanly after fan cleaning or repasting
  if (itemId === "fan_cleaning" || itemId === "thermal_paste") {
    state.thermal.idleTempSum = 0;
    state.thermal.idleTempCount = 0;
    state.thermal.hotSpikesCount = 0;
    state.thermal.peakTempC = null;
  }
  stateDirty = true;
  persistCareState(true);
  return getLaptopHealthReport(false);
}

/**
 * Lightweight zero-spawn hook invoked from systemControl's existing telemetry
 * loop. Tracks thermal trends and returns an optional proactive care advisory
 * (rate-limited to at most once every 20 hours per category).
 */
export function recordThermalTelemetryAndAdvise(input: {
  tempC: number | null;
  cpuLoadPercent: number | null;
  workloadState: string;
  batteryMode: string;
  onBattery: boolean;
}): string | null {
  const state = getCareState();
  const now = Date.now();

  if (input.tempC !== null && Number.isFinite(input.tempC) && input.tempC > 15 && input.tempC < 120) {
    state.thermal.sampleCount += 1;
    state.thermal.lastTempC = input.tempC;
    if (state.thermal.peakTempC === null || input.tempC > state.thermal.peakTempC) {
      state.thermal.peakTempC = input.tempC;
    }

    // Track idle/light baseline temperature (keeps rolling window bounded)
    if (
      (input.workloadState === "idle" || input.workloadState === "normal") &&
      (input.cpuLoadPercent ?? 0) <= 25
    ) {
      if (state.thermal.idleTempCount >= 60) {
        const avg = state.thermal.idleTempSum / state.thermal.idleTempCount;
        state.thermal.idleTempSum = avg * 20;
        state.thermal.idleTempCount = 20;
      }
      state.thermal.idleTempSum += input.tempC;
      state.thermal.idleTempCount += 1;
    }

    if (input.tempC >= 89) {
      const lastSpike = state.thermal.lastHotSpikeAt
        ? Date.parse(state.thermal.lastHotSpikeAt)
        : 0;
      // Count distinct spikes separated by at least 2 minutes
      if (now - lastSpike >= 120_000) {
        state.thermal.hotSpikesCount += 1;
        state.thermal.lastHotSpikeAt = new Date(now).toISOString();
      }
    }

    stateDirty = true;
    persistCareState(false);
  }

  const canEmit = (key: string) =>
    now - (state.lastAdvisoryAt[key] ?? 0) >= ADVISORY_COOLDOWN_MS;
  const markEmitted = (key: string) => {
    state.lastAdvisoryAt[key] = now;
    stateDirty = true;
    persistCareState(true);
  };

  // 1. Proactive Thermal Care Advisory (dusty fan / drying paste)
  const thermal = buildThermalStats(state);
  if (
    thermal.dustOrPasteSuspected &&
    state.thermal.sampleCount >= 4 &&
    canEmit("thermal_care")
  ) {
    markEmitted("thermal_care");
    return `🛠️ Tips Perawatan Mesin: ${thermal.thermalDiagnosis} Rekomendasi: bersihkan debu kipas/heatsink, dan saat repaste gunakan Honeywell PTM7950 atau Arctic MX-6 / Noctua NT-H2. Ketik /rawat untuk panduan lengkap.`;
  }

  // 2. Proactive Overdue Maintenance Reminder
  const schedule = buildMaintenanceSchedule(
    state,
    thermal,
    cachedStorage?.volumes ?? [],
  );
  const overdue = schedule.find((m) => m.status === "due" || m.status === "urgent");
  if (overdue && canEmit(`maint_${overdue.id}`)) {
    markEmitted(`maint_${overdue.id}`);
    return `🧰 Pengingat Perawatan Laptop: ${overdue.title} — ${overdue.reason} Ketik /rawat untuk detail & panduan aman.`;
  }

  return null;
}

export function formatLaptopHealthMarkdown(report: LaptopHealthReport): string {
  const bat = report.batteryHealth;
  const batText =
    bat.healthPercent !== null
      ? `**${bat.healthPercent}%** (${((bat.fullChargeCapacityMwh ?? 0) / 1000).toFixed(1)} Wh / desain ${((bat.designCapacityMwh ?? 0) / 1000).toFixed(1)} Wh${bat.batteryName ? ` · ${bat.batteryName}` : ""})`
      : "Tidak terbaca";

  const driveLines = report.drives.length
    ? report.drives
        .map((d) => `- **${d.name}** (${d.mediaType}): ${d.healthStatus} / ${d.operationalStatus}`)
        .join("\n")
    : "- Tidak terbaca";

  const volLines = report.volumes
    .map((v) => `- **${v.drive}** bebas **${v.freeGb} GB** / ${v.totalGb} GB (${v.freePercent}%)`)
    .join("\n");

  const maintLines = report.maintenance
    .map((m) => {
      const icon =
        m.status === "urgent"
          ? "🔴"
          : m.status === "due"
            ? "🟠"
            : m.status === "due_soon"
              ? "🟡"
              : "🟢";
      return `${icon} **${m.title}** — ${m.reason}`;
    })
    .join("\n");

  const tipLines = report.activeTips
    .map((t) => `- **${t.title}**: ${t.summary}`)
    .join("\n");

  return [
    `### 🛡️ Laporan Kesehatan & Perawatan Laptop`,
    `- **Skor Kesehatan:** **${report.overallScore}/100 (${report.grade})**`,
    `- **Kesehatan Baterai:** ${batText}`,
    `- **Tren Suhu Mesin:** Idle rata-rata ${report.thermal.idleTempAvgC !== null ? `${report.thermal.idleTempAvgC}°C` : "mengumpulkan"} · Puncak ${report.thermal.peakTempC !== null ? `${report.thermal.peakTempC.toFixed(0)}°C` : "-"} · Lonjakan panas: ${report.thermal.hotSpikesCount}×`,
    `- **Diagnosis Thermal:** ${report.thermal.thermalDiagnosis}`,
    "",
    "**Kesehatan Disk & Ruang Penyimpanan:**",
    driveLines,
    volLines,
    "",
    "**Jadwal Perawatan Mesin & Sistem:**",
    maintLines,
    "",
    "**Rekomendasi Aktif:**",
    tipLines,
    "",
    "_Ketik `/tips` untuk panduan bersihkan kipas & rekomendasi thermal paste/pad terbaik, atau `/done kipas` / `/done paste` setelah selesai merawat._",
  ].join("\n");
}

export function formatHardwareCareGuidesMarkdown(topic?: string): string {
  const q = (topic ?? "").toLowerCase();
  const filtered = q
    ? HARDWARE_CARE_GUIDES.filter(
        (g) =>
          (q.includes("kipas") || q.includes("fan") || q.includes("debu")
            ? g.id === "fan"
            : false) ||
          (q.includes("paste") || q.includes("pasta") || q.includes("ptm")
            ? g.id === "paste"
            : false) ||
          (q.includes("pad") || q.includes("putty") || q.includes("vrm") || q.includes("vram")
            ? g.id === "pads"
            : false) ||
          (q.includes("baterai") || q.includes("batre") || q.includes("ssd")
            ? g.id === "battery_ssd"
            : false),
      )
    : HARDWARE_CARE_GUIDES;

  const list = filtered.length > 0 ? filtered : HARDWARE_CARE_GUIDES;
  return [
    "### 🧰 Panduan Perawatan Mesin Laptop agar Awet & Dingin",
    ...list.map(
      (g) =>
        `\n**${g.title}**\n_${g.subtitle}_\n${g.bullets.map((b) => `- ${b}`).join("\n")}`,
    ),
    "",
    "_Tip: Ketik `/rawat` untuk cek skor kesehatan baterai, SSD, & tren suhu laptop Anda, atau `/done kipas` / `/done paste` untuk mencatat jadwal perawatan._",
  ].join("\n");
}

export function isHardwareCareQuestion(rawText: string): boolean {
  const t = rawText.toLowerCase();
  return (
    /\b(thermal\s*paste|thermal\s*pad|thermal\s*putty|pasta\s*prosesor|ganti\s*pasta|repaste|ptm7950)\b/.test(
      t,
    ) ||
    /\b(bersih\w*\s*kipas|bersihin\s*kipas|debu\s*kipas|heatsink|perawatan\s*laptop|rawat\s*laptop|rawat\s*mesin|agar\s*laptop\s*awet)\b/.test(
      t,
    ) ||
    /\b(jaga\s*baterai|rawat\s*baterai|tips\s*baterai|baterai.*awet|awet.*baterai|rawat\s*ssd|ssd\s*awet)\b/.test(
      t,
    )
  );
}
