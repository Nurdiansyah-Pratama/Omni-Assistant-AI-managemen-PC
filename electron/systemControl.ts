import { app, powerMonitor, shell } from "electron";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { readLibreHardwareMonitor } from "./libreHardwareMonitor";
import {
  getSamsungMagicianStatus,
  openSamsungMagician,
  runSamsungMagicianAutomation,
  setSamsungMagicianMode,
  type SamsungMagicianStatus,
  type SamsungMode,
} from "./samsungMagician";
import { readWindowsHardware } from "./windowsHardware";
import { showNotification } from "./notification_service";
import { addDecision } from "./memory_manager";
import { recordThermalTelemetryAndAdvise } from "./laptop_care";
import { isProcessElevated } from "./startup_manager";
import {
  applyDisplayRefreshRate,
  getAiStudioCameraStatus,
  getGHelperStatus,
  markWmiSyncTimestamp,
  openAiStudioCameraApp,
  openGHelperApp,
  pollGHelperExternalChange,
  readDisplayRefreshInfo,
  startGHelperConfigWatcher,
  stopGHelperConfigWatcher,
  syncStateToGHelperConfig,
  syncStateToMyAsusIni,
  type AiStudioCameraStatus,
  type DisplayRefreshStatus,
  type GHelperExternalChange,
  type GHelperSyncStatus,
} from "./ghelper_bridge";

const execFileAsync = promisify(execFile);
const POWERSHELL = path.join(
  process.env.WINDIR ?? "C:\\Windows",
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);
const ASUS_VALUES_FILE =
  "C:\\ProgramData\\ASUS\\MyASUS\\UWPValue.ini";

const ASUS_DEVICE = {
  thermalPolicyVivo: 0x00110019,
  batteryLimit: 0x00120057,
} as const;

export type FanMode = "standard" | "performance";
export type BatteryMode = "full" | "balanced" | "lifespan";
export type WorkloadState = "idle" | "normal" | "heavy" | "gaming";

export interface AutomationSettings {
  enabled: boolean;
  adaptiveFanByWorkload: boolean;
  hotTemperature: number;
  normalTemperature: number;
  autoBatteryProtectionEnabled: boolean;
  batteryFullHoldMinutes: number;
  batteryBalancedOnHeavyLoad: boolean;
  heavyLoadAppThreshold: number;
  memoryWarningPercent: number;
  memoryCleanupEnabled: boolean;
  checkIntervalSeconds: number;
  samsungAutomationEnabled: boolean;
  samsungPerformanceNotificationsEnabled: boolean;
  samsungHighLoadPercent: number;
  samsungIdleLoadPercent: number;
  samsungMaxPerformanceTemperature: number;
  ghelperSyncEnabled: boolean;
  autoRefreshRateEnabled: boolean;
}

export interface SystemStatus {
  temperatureCelsius: number | null;
  temperatureSource: string;
  hardwareMonitorConnected: boolean;
  cpuLoadPercent: number | null;
  gpuName: string | null;
  gpuTemperatureCelsius: number | null;
  gpuLoadPercent: number | null;
  gpuSharedMemoryUsedMb: number | null;
  gpuSharedMemoryTotalMb: number | null;
  fanRpm: number | null;
  fanSource: string;
  memoryUsedPercent: number;
  memoryAvailableMb: number;
  onBattery: boolean;
  batteryPercent: number | null;
  fanMode: FanMode;
  batteryMode: BatteryMode;
  workloadState: WorkloadState;
  workloadSummary: string;
  heavyAppCount: number;
  batteryFullCountdownMinutes: number | null;
  pendingBatteryRule: {
    id: string;
    threshold: number;
    title: string;
  } | null;
  isAdmin: boolean;
  activeOverrides: {
    fan: {
      mode: FanMode;
      remainingMinutes: number;
      source: "chat" | "panel" | "ghelper";
    } | null;
    battery: {
      mode: BatteryMode;
      remainingMinutes: number;
      source: "chat" | "panel" | "ghelper";
    } | null;
  };
  ghelper: GHelperSyncStatus;
  display: DisplayRefreshStatus;
  aiStudioCamera: AiStudioCameraStatus;
  samsungMagician: SamsungMagicianStatus;
  automationEnabled: boolean;
  lastAction: string;
  lastError: string;
  topMemoryProcesses: Array<{ name: string; memoryMb: number }>;
  updatedAt: string;
}

export interface MemoryCleanupResult {
  attemptedProcesses: number;
  trimmedProcesses: number;
  releasedMb: number;
  message: string;
}

const defaultSettings: AutomationSettings = {
  enabled: true,
  adaptiveFanByWorkload: true,
  hotTemperature: 82,
  normalTemperature: 68,
  autoBatteryProtectionEnabled: true,
  batteryFullHoldMinutes: 0,
  batteryBalancedOnHeavyLoad: true,
  heavyLoadAppThreshold: 4,
  memoryWarningPercent: 90,
  memoryCleanupEnabled: true,
  checkIntervalSeconds: 20,
  samsungAutomationEnabled: false,
  samsungPerformanceNotificationsEnabled: true,
  samsungHighLoadPercent: 65,
  samsungIdleLoadPercent: 5,
  samsungMaxPerformanceTemperature: 65,
  ghelperSyncEnabled: true,
  autoRefreshRateEnabled: true,
};

type SystemNoticeListener = (notice: {
  id: string;
  message: string;
  createdAt: string;
}) => void;

const systemNoticeListeners = new Set<SystemNoticeListener>();

export function onSystemNotice(listener: SystemNoticeListener) {
  systemNoticeListeners.add(listener);
  return () => {
    systemNoticeListeners.delete(listener);
  };
}

function emitSystemNotice(message: string) {
  showNotification("Omni Assistant", message);
  const notice = {
    id: `sys-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    message,
    createdAt: new Date().toISOString(),
  };
  for (const listener of systemNoticeListeners) {
    try {
      listener(notice);
    } catch {}
  }
}

let automationSettings = defaultSettings;
let automationTimer: NodeJS.Timeout | null = null;
let lastAction = "Proteksi baterai & kipas adaptif siap aktif.";
let lastError = "";
let lastFanChangeAt = 0;
let lastBatteryAutoChangeAt = 0;
let lastMemoryCleanupAt = 0;
let lastAppliedBatteryMode: BatteryMode | null = null;
let lastAppliedFanMode: FanMode | null = null;
let manualFullOverrideUntil = 0;
let manualBatteryOverrideUntil = 0;
let manualBatteryOverrideMode: BatteryMode | null = null;
let manualBatteryOverrideSource: "chat" | "panel" | "ghelper" = "panel";
let manualFanOverrideUntil = 0;
let manualFanOverrideMode: FanMode | null = null;
let manualFanOverrideSource: "chat" | "panel" | "ghelper" = "panel";
let manualRefreshOverrideHz: number | null = null;
let manualRefreshOverrideUntil = 0;
let lastAutoRefreshPowerState: boolean | null = null;
let powerMonitorBound = false;
let batteryFullReachedAt: number | null = null;
let batteryFullNotified = false;
let heavyLoadStreak = 0;
let calmLoadStreak = 0;
let lastFullHardwareCycleAt = 0;
let lastBatteryGuardPollAt = 0;
let prevCpuTotals: { idle: number; total: number } | null = null;
let pendingBatteryTargetChecker:
  | (() => { id: string; threshold: number; title: string } | null)
  | null = null;

export function setPendingBatteryTargetChecker(
  checker: () => { id: string; threshold: number; title: string } | null,
) {
  pendingBatteryTargetChecker = checker;
}

export function hasActiveFanOverride(): boolean {
  return manualFanOverrideMode !== null && manualFanOverrideUntil > Date.now();
}

export function hasActiveBatteryOverride(): boolean {
  return (
    (manualBatteryOverrideMode !== null &&
      manualBatteryOverrideUntil > Date.now()) ||
    Boolean(pendingBatteryTargetChecker?.())
  );
}

const MEMORY_CLEANUP_COOLDOWN_MS = 10 * 60 * 1000;
const BATTERY_AUTO_COOLDOWN_MS = 10 * 60 * 1000;
const DEFAULT_MANUAL_FAN_OVERRIDE_MINUTES = 60;
const DEFAULT_MANUAL_BATTERY_OVERRIDE_MINUTES = 90;
const CRITICAL_THERMAL_OVERRIDE_C = 93;
const BATTERY_GUARD_POLL_MS = 45_000;
const GPU_HEARTBEAT_MS = 60_000;

const IGNORED_SYSTEM_PROCS = new Set([
  "svchost",
  "system",
  "idle",
  "memory compression",
  "dwm",
  "csrss",
  "explorer",
  "searchhost",
  "startmenuexperiencehost",
  "shellexperiencehost",
  "runtimebroker",
  "msmpeng",
  "omni assistant",
  "electron",
]);

const GAME_PROC_KEYWORDS = [
  "steam",
  "epicgameslauncher",
  "valorant",
  "genshinimpact",
  "starrail",
  "zenlesszonezero",
  "roblox",
  "minecraft",
  "gta5",
  "cs2",
  "dota2",
  "league of legends",
  "eldenring",
  "cyberpunk",
  "forzahorizon",
  "pubg",
  "tslgame",
  "overwatch",
  "r5apex",
  "fortnite",
  "wuthering",
  "eafc",
  "fc24",
  "fc25",
  "bluestacks",
  "hd-player",
  "ldplayer",
];

function sampleNativeCpuLoadPercent(): number {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    idle += cpu.times.idle;
    total +=
      cpu.times.user +
      cpu.times.nice +
      cpu.times.sys +
      cpu.times.idle +
      cpu.times.irq;
  }
  if (!prevCpuTotals) {
    prevCpuTotals = { idle, total };
    return 0;
  }
  const diffIdle = idle - prevCpuTotals.idle;
  const diffTotal = total - prevCpuTotals.total;
  prevCpuTotals = { idle, total };
  if (diffTotal <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((1 - diffIdle / diffTotal) * 100)));
}

export function classifyWorkload(input: {
  cpuLoadPercent: number | null;
  gpuLoadPercent: number | null;
  memoryUsedPercent: number;
  temperatureCelsius: number | null;
  topMemoryProcesses: Array<{ name: string; memoryMb: number }>;
  heavyLoadAppThreshold?: number;
}): {
  state: WorkloadState;
  summary: string;
  heavyAppCount: number;
} {
  const cpu = input.cpuLoadPercent ?? 0;
  const gpu = input.gpuLoadPercent ?? 0;
  const ram = input.memoryUsedPercent;
  const temp = input.temperatureCelsius;
  const threshold = Math.max(2, input.heavyLoadAppThreshold ?? 4);

  const distinctHeavyApps = new Set<string>();
  let detectedGameName: string | null = null;

  for (const proc of input.topMemoryProcesses) {
    const norm = proc.name.toLowerCase().replace(/\.exe$/i, "");
    if (!norm || IGNORED_SYSTEM_PROCS.has(norm)) continue;
    if (proc.memoryMb >= 250) {
      distinctHeavyApps.add(norm);
    }
    if (
      !detectedGameName &&
      GAME_PROC_KEYWORDS.some((kw) => norm.includes(kw))
    ) {
      detectedGameName = proc.name;
    }
  }

  const heavyAppCount = distinctHeavyApps.size;

  if (gpu >= 45 || (detectedGameName && (gpu >= 20 || cpu >= 35))) {
    const detail = detectedGameName
      ? `${detectedGameName}${gpu >= 20 ? `, GPU ${Math.round(gpu)}%` : ""}`
      : `GPU ${Math.round(gpu)}%`;
    return {
      state: "gaming",
      summary: `Gaming terdeteksi (${detail})`,
      heavyAppCount,
    };
  }

  const reasons: string[] = [];
  if (heavyAppCount >= threshold && (ram >= 68 || cpu >= 35)) {
    reasons.push(`${heavyAppCount} app berat`);
  }
  if (cpu >= 65) reasons.push(`CPU ${Math.round(cpu)}%`);
  if (ram >= 82) reasons.push(`RAM ${ram}%`);
  if (temp !== null && temp >= 76) reasons.push(`Suhu ${temp.toFixed(0)}°C`);

  if (reasons.length > 0) {
    return {
      state: "heavy",
      summary: `Kerja berat (${reasons.join(", ")})`,
      heavyAppCount,
    };
  }

  if (cpu >= 20 || gpu >= 15 || heavyAppCount >= 2 || ram >= 60) {
    return {
      state: "normal",
      summary: `Normal (${heavyAppCount} app aktif, RAM ${ram}%)`,
      heavyAppCount,
    };
  }

  return {
    state: "idle",
    summary: `Santai (RAM ${ram}%)`,
    heavyAppCount,
  };
}

function getSettingsFile() {
  return path.join(app.getPath("userData"), "system-automation.json");
}

function getHardwareStateFile() {
  return path.join(app.getPath("userData"), "hardware-state.json");
}

interface PersistedHardwareState {
  fanMode?: FanMode;
  batteryMode?: BatteryMode;
  updatedAt?: string;
}

function loadHardwareState() {
  try {
    const raw = JSON.parse(
      fs.readFileSync(getHardwareStateFile(), "utf8"),
    ) as PersistedHardwareState;
    if (raw.fanMode === "standard" || raw.fanMode === "performance") {
      lastAppliedFanMode = raw.fanMode;
    }
    if (
      raw.batteryMode === "full" ||
      raw.batteryMode === "balanced" ||
      raw.batteryMode === "lifespan"
    ) {
      lastAppliedBatteryMode = raw.batteryMode;
    }
  } catch {
    // First boot — no saved hardware state yet
  }
}

function saveHardwareState() {
  try {
    const filePath = getHardwareStateFile();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const payload: PersistedHardwareState = {
      ...(lastAppliedFanMode ? { fanMode: lastAppliedFanMode } : {}),
      ...(lastAppliedBatteryMode ? { batteryMode: lastAppliedBatteryMode } : {}),
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), "utf8");
  } catch {
    // Never crash on hardware state persistence
  }
}

export function parseAsusDstsValue(rawResult: unknown): number | null {
  const num = Number(rawResult);
  if (!Number.isFinite(num) || num < 0x10000) return null;
  return num & 0xffff;
}

let lastAsusSyncAt = 0;
const ASUS_SYNC_INTERVAL_MS = 90_000;

export async function syncHardwareStateFromAsusWmi(force = false): Promise<{
  synced: boolean;
  fanMode: FanMode | null;
  batteryMode: BatteryMode | null;
}> {
  const now = Date.now();
  if (!force && lastAsusSyncAt > 0 && now - lastAsusSyncAt < ASUS_SYNC_INTERVAL_MS) {
    return {
      synced: false,
      fanMode: lastAppliedFanMode,
      batteryMode: lastAppliedBatteryMode,
    };
  }
  const elevated = await isProcessElevated();
  if (!elevated) {
    return {
      synced: false,
      fanMode: lastAppliedFanMode,
      batteryMode: lastAppliedBatteryMode,
    };
  }

  lastAsusSyncAt = now;
  try {
    const output = await runPowerShell(`
      $asus = Get-WmiObject -Namespace root\\wmi -Class AsusAtkWmi_WMNB -ErrorAction Stop
      if (-not $asus) { exit 0 }
      $fan = $null
      $bat = $null
      try { $fan = $asus.DSTS([uint32]${ASUS_DEVICE.thermalPolicyVivo}).result } catch {}
      try { $bat = $asus.DSTS([uint32]${ASUS_DEVICE.batteryLimit}).result } catch {}
      [pscustomobject]@{ fan = $fan; bat = $bat } | ConvertTo-Json -Compress
    `);
    if (!output) {
      return {
        synced: false,
        fanMode: lastAppliedFanMode,
        batteryMode: lastAppliedBatteryMode,
      };
    }

    const parsed = JSON.parse(output) as { fan?: unknown; bat?: unknown };
    const fanVal = parseAsusDstsValue(parsed.fan);
    const batVal = parseAsusDstsValue(parsed.bat);
    let changed = false;

    if (fanVal === 2 || fanVal === 0 || fanVal === 1) {
      const detectedFan: FanMode = fanVal === 2 ? "performance" : "standard";
      if (lastAppliedFanMode !== detectedFan) {
        lastAppliedFanMode = detectedFan;
        changed = true;
      }
    }
    if (batVal === 60 || batVal === 80 || batVal === 100) {
      const detectedBat: BatteryMode =
        batVal === 60 ? "lifespan" : batVal === 80 ? "balanced" : "full";
      if (lastAppliedBatteryMode !== detectedBat) {
        lastAppliedBatteryMode = detectedBat;
        changed = true;
      }
    }

    if (changed) {
      saveHardwareState();
      if (automationSettings.ghelperSyncEnabled) {
        syncStateToGHelperConfig({
          ...(lastAppliedFanMode ? { fanMode: lastAppliedFanMode } : {}),
          ...(lastAppliedBatteryMode
            ? { batteryMode: lastAppliedBatteryMode }
            : {}),
        });
        syncStateToMyAsusIni({
          ...(lastAppliedFanMode ? { fanMode: lastAppliedFanMode } : {}),
          ...(lastAppliedBatteryMode
            ? { batteryMode: lastAppliedBatteryMode }
            : {}),
        });
      }
      markWmiSyncTimestamp();
    }
    return {
      synced: true,
      fanMode: lastAppliedFanMode,
      batteryMode: lastAppliedBatteryMode,
    };
  } catch {
    return {
      synced: false,
      fanMode: lastAppliedFanMode,
      batteryMode: lastAppliedBatteryMode,
    };
  }
}

function readAsusValue(section: string) {
  try {
    const content = fs.readFileSync(ASUS_VALUES_FILE, "utf8");
    const match = content.match(
      new RegExp(`\\[${section}\\][\\s\\S]*?value=(\\d+)`, "i"),
    );
    return match ? Number(match[1]) : null;
  } catch {
    return null;
  }
}

function loadSettings() {
  try {
    const stored = JSON.parse(
      fs.readFileSync(getSettingsFile(), "utf8"),
    ) as Partial<AutomationSettings>;
    automationSettings = sanitizeSettings({
      ...defaultSettings,
      ...stored,
    });
  } catch {
    automationSettings = defaultSettings;
  }
}

function sanitizeSettings(
  input: Partial<AutomationSettings>,
): AutomationSettings {
  const hotTemperature = Math.min(
    95,
    Math.max(72, Number(input.hotTemperature) || defaultSettings.hotTemperature),
  );
  const normalTemperature = Math.min(
    hotTemperature - 5,
    Math.max(52, Number(input.normalTemperature) || defaultSettings.normalTemperature),
  );

  return {
    enabled:
      typeof input.enabled === "boolean"
        ? input.enabled
        : defaultSettings.enabled,
    adaptiveFanByWorkload:
      typeof input.adaptiveFanByWorkload === "boolean"
        ? input.adaptiveFanByWorkload
        : defaultSettings.adaptiveFanByWorkload,
    hotTemperature,
    normalTemperature,
    autoBatteryProtectionEnabled:
      typeof input.autoBatteryProtectionEnabled === "boolean"
        ? input.autoBatteryProtectionEnabled
        : defaultSettings.autoBatteryProtectionEnabled,
    batteryFullHoldMinutes: Math.min(
      180,
      Math.max(
        0,
        Number.isFinite(Number(input.batteryFullHoldMinutes))
          ? Math.round(Number(input.batteryFullHoldMinutes))
          : defaultSettings.batteryFullHoldMinutes,
      ),
    ),
    batteryBalancedOnHeavyLoad:
      typeof input.batteryBalancedOnHeavyLoad === "boolean"
        ? input.batteryBalancedOnHeavyLoad
        : defaultSettings.batteryBalancedOnHeavyLoad,
    heavyLoadAppThreshold: Math.min(
      10,
      Math.max(
        2,
        Number(input.heavyLoadAppThreshold) ||
          defaultSettings.heavyLoadAppThreshold,
      ),
    ),
    memoryWarningPercent: Math.min(
      98,
      Math.max(80, Number(input.memoryWarningPercent) || 90),
    ),
    memoryCleanupEnabled: input.memoryCleanupEnabled !== false,
    checkIntervalSeconds: Math.min(
      60,
      Math.max(10, Number(input.checkIntervalSeconds) || defaultSettings.checkIntervalSeconds),
    ),
    samsungAutomationEnabled: Boolean(
      input.samsungAutomationEnabled,
    ),
    samsungPerformanceNotificationsEnabled:
      input.samsungPerformanceNotificationsEnabled !== false,
    samsungHighLoadPercent: Math.min(
      95,
      Math.max(40, Number(input.samsungHighLoadPercent) || 65),
    ),
    samsungIdleLoadPercent: Math.min(
      20,
      Math.max(1, Number(input.samsungIdleLoadPercent) || 5),
    ),
    samsungMaxPerformanceTemperature: Math.min(
      75,
      Math.max(
        55,
        Number(input.samsungMaxPerformanceTemperature) || 65,
      ),
    ),
    ghelperSyncEnabled:
      typeof input.ghelperSyncEnabled === "boolean"
        ? input.ghelperSyncEnabled
        : defaultSettings.ghelperSyncEnabled,
    autoRefreshRateEnabled:
      typeof input.autoRefreshRateEnabled === "boolean"
        ? input.autoRefreshRateEnabled
        : defaultSettings.autoRefreshRateEnabled,
  };
}

async function runPowerShell(script: string) {
  const { stdout } = await execFileAsync(
    POWERSHELL,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
    {
      windowsHide: true,
      timeout: 15_000,
      maxBuffer: 1024 * 1024,
    },
  );

  return stdout.trim();
}

async function readTemperature(): Promise<{
  celsius: number | null;
  source: string;
}> {
  try {
    const output = await runPowerShell(`
      $result = $null

      try {
        $samples = (Get-Counter '\\Thermal Zone Information(*)\\High Precision Temperature' -SampleInterval 1 -MaxSamples 1 -ErrorAction Stop).CounterSamples
        $values = $samples | ForEach-Object {
          [pscustomobject]@{
            celsius = [math]::Round(($_.CookedValue / 10) - 273.15, 1)
            sensor = $_.InstanceName
          }
        } | Where-Object { $_.celsius -ge 20 -and $_.celsius -le 120 } | Sort-Object celsius -Descending

        if ($values) {
          $hottest = $values | Select-Object -First 1
          $result = [pscustomobject]@{
            celsius = $hottest.celsius
            source = ('Windows ACPI ' + $hottest.sensor)
          }
        }
      } catch {}

      if (-not $result) {
        try {
          $values = Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction Stop | ForEach-Object {
            [pscustomobject]@{
              celsius = [math]::Round(($_.CurrentTemperature / 10) - 273.15, 1)
              sensor = $_.InstanceName
            }
          } | Where-Object { $_.celsius -ge 20 -and $_.celsius -le 120 } | Sort-Object celsius -Descending

          if ($values) {
            $hottest = $values | Select-Object -First 1
            $result = [pscustomobject]@{
              celsius = $hottest.celsius
              source = ('ACPI WMI ' + $hottest.sensor)
            }
          }
        } catch {}
      }

      if ($result) { $result | ConvertTo-Json -Compress }
    `);

    if (!output) return { celsius: null, source: "Sensor tidak tersedia" };

    const parsed = JSON.parse(output) as {
      celsius?: unknown;
      source?: unknown;
    };
    const celsius = Number(parsed.celsius);

    return Number.isFinite(celsius)
      ? {
          celsius,
          source:
            typeof parsed.source === "string"
              ? parsed.source
              : "Windows ACPI",
        }
      : { celsius: null, source: "Sensor tidak tersedia" };
  } catch {
    return { celsius: null, source: "Sensor tidak tersedia" };
  }
}

export async function freeUpMemory(): Promise<MemoryCleanupResult> {
  const freeMemoryBefore = os.freemem();
  const output = await runPowerShell(`
    Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class OmniWorkingSet {
  [DllImport("psapi.dll", SetLastError = true)]
  public static extern bool EmptyWorkingSet(IntPtr process);
}
'@

    $excluded = @(
      'idle', 'system', 'registry', 'memory compression', 'secure system',
      'csrss', 'smss', 'wininit', 'services', 'lsass', 'winlogon',
      'fontdrvhost', 'dwm', 'explorer', 'powershell', 'electron',
      'msmpeng', 'securityhealthservice', 'vmmem', 'vmmemwsl',
      'com.docker.backend'
    )
    $targets = Get-Process -ErrorAction SilentlyContinue |
      Where-Object {
        $_.WorkingSet64 -ge 300MB -and
        $_.MainWindowHandle -eq 0 -and
        $excluded -notcontains $_.ProcessName.ToLowerInvariant()
      } |
      Sort-Object WorkingSet64 -Descending |
      Select-Object -First 5

    $trimmed = 0
    foreach ($process in $targets) {
      try {
        if ([OmniWorkingSet]::EmptyWorkingSet($process.Handle)) {
          $trimmed++
        }
      } catch {}
    }

    Start-Sleep -Milliseconds 400
    [pscustomobject]@{
      attemptedProcesses = @($targets).Count
      trimmedProcesses = $trimmed
    } | ConvertTo-Json -Compress
  `);
  const freeMemoryAfter = os.freemem();

  const parsed = JSON.parse(output) as {
    attemptedProcesses?: unknown;
    trimmedProcesses?: unknown;
    releasedMb?: unknown;
  };
  const result = {
    attemptedProcesses: Number(parsed.attemptedProcesses) || 0,
    trimmedProcesses: Number(parsed.trimmedProcesses) || 0,
    releasedMb: Math.max(
      0,
      Math.round((freeMemoryAfter - freeMemoryBefore) / 1024 / 1024),
    ),
  };
  const message =
    result.trimmedProcesses > 0
      ? `Working set ${result.trimmedProcesses} proses background diringankan; sekitar ${result.releasedMb} MB menjadi tersedia.`
      : "Tidak ada proses background yang aman untuk diringankan.";

  lastMemoryCleanupAt = Date.now();
  lastAction = message;
  lastError = "";

  return { ...result, message };
}

let cachedTopProcesses: Array<{ name: string; memoryMb: number }> = [];
let lastTopProcessesReadAt = 0;
const TOP_PROCESSES_CACHE_TTL_MS = 8_000;

async function readTopMemoryProcesses() {
  const now = Date.now();
  if (cachedTopProcesses.length > 0 && now - lastTopProcessesReadAt < TOP_PROCESSES_CACHE_TTL_MS) {
    return cachedTopProcesses;
  }

  try {
    const output = await runPowerShell(`
      Get-Process | Group-Object ProcessName | ForEach-Object { [pscustomobject]@{ name = $_.Name; memoryMb = [math]::Round((($_.Group | Measure-Object WorkingSet64 -Sum).Sum) / 1MB) } } | Sort-Object memoryMb -Descending | Select-Object -First 12 | ConvertTo-Json -Compress
    `);
    const parsed = JSON.parse(output) as
      | { name: string; memoryMb: number }
      | Array<{ name: string; memoryMb: number }>;
    const result = Array.isArray(parsed) ? parsed : [parsed];
    cachedTopProcesses = result;
    lastTopProcessesReadAt = Date.now();
    return result;
  } catch {
    return cachedTopProcesses;
  }
}

function getFanMode(): FanMode {
  if (lastAppliedFanMode) return lastAppliedFanMode;
  return readAsusValue("FanProfile") === 2
    ? "performance"
    : "standard";
}

export interface BatteryStateSample {
  percent: number | null;
  isFullyCharged: boolean;
  batteryStatusCode: number | null;
}

let cachedBatteryState: BatteryStateSample = {
  percent: null,
  isFullyCharged: false,
  batteryStatusCode: null,
};
let lastBatteryReadAt = 0;
let pendingBatteryRead: Promise<BatteryStateSample> | null = null;
const BATTERY_CACHE_TTL_MS = 10_000;

export async function readBatteryState(force = false): Promise<BatteryStateSample> {
  const now = Date.now();
  if (!force && lastBatteryReadAt > 0 && now - lastBatteryReadAt < BATTERY_CACHE_TTL_MS) {
    return cachedBatteryState;
  }
  if (pendingBatteryRead) return pendingBatteryRead;

  pendingBatteryRead = (async () => {
    try {
      const output = await runPowerShell(`
        $bat = Get-CimInstance -ClassName Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($bat -and $null -ne $bat.EstimatedChargeRemaining) {
          [pscustomobject]@{
            percent = [int]$bat.EstimatedChargeRemaining
            status = [int]$bat.BatteryStatus
          } | ConvertTo-Json -Compress
        } else {
          Add-Type -AssemblyName System.Windows.Forms
          $ps = [System.Windows.Forms.SystemInformation]::PowerStatus
          if ($ps.BatteryChargeStatus -ne 'NoSystemBattery') {
            [pscustomobject]@{
              percent = [int][math]::Round($ps.BatteryLifePercent * 100)
              status = if ($ps.BatteryLifePercent -ge 1) { 3 } elseif ($ps.PowerLineStatus -eq 'Online') { 2 } else { 1 }
            } | ConvertTo-Json -Compress
          }
        }
      `);
      if (output) {
        const parsed = JSON.parse(output) as { percent?: unknown; status?: unknown };
        const pct = Number(parsed.percent);
        const st = Number(parsed.status);
        const validPct = Number.isFinite(pct) && pct >= 0 && pct <= 100 ? pct : null;
        const validStatus = Number.isFinite(st) ? st : null;
        cachedBatteryState = {
          percent: validPct,
          // Win32_Battery.BatteryStatus: 3 = Fully Charged; some ASUS laptops report 100% with status 2 (AC)
          isFullyCharged: validStatus === 3 || validPct === 100,
          batteryStatusCode: validStatus,
        };
      }
      lastBatteryReadAt = Date.now();
      return cachedBatteryState;
    } catch {
      lastBatteryReadAt = Date.now();
      return cachedBatteryState;
    } finally {
      pendingBatteryRead = null;
    }
  })();

  return pendingBatteryRead;
}

export async function readBatteryPercent(force = false): Promise<number | null> {
  const state = await readBatteryState(force);
  return state.percent;
}

export function getBatteryMode(): BatteryMode {
  if (lastAppliedBatteryMode) return lastAppliedBatteryMode;
  const value = readAsusValue("BatteryHealthCharging");
  if (value === 60) return "lifespan";
  if (value === 80) return "balanced";
  return "full";
}

async function setAsusDevice(deviceId: number, value: number) {
  let output: string;

  try {
    output = await runPowerShell(`
      $asus = Get-WmiObject -Namespace root\\wmi -Class AsusAtkWmi_WMNB -ErrorAction Stop
      if (-not $asus) { throw 'ASUS WMI interface tidak tersedia.' }
      $result = $asus.DEVS([uint32]${deviceId}, [uint32]${value})
      if ($result.result -ne 1 -and $result.result -ne 0) { throw ('ASUS menolak perubahan. Code: ' + $result.result) }
      'ok'
    `);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : String(error);

    if (/access (is )?denied|unauthorized|0x80041003/i.test(message)) {
      throw new Error(
        "Akses ASUS WMI membutuhkan izin Administrator. Tutup Omni, lalu buka sekali dengan klik kanan → Run as administrator (setelah itu Omni otomatis mengaktifkan Auto-Admin saat boot).",
      );
    }

    throw new Error(
      "ASUS System Control Interface gagal diakses. Pastikan drivernya aktif dan coba jalankan Omni sebagai Administrator.",
    );
  }

  if (output !== "ok") {
    throw new Error("ASUS WMI tidak mengonfirmasi perubahan.");
  }
}

function getActiveOverridesSnapshot() {
  const now = Date.now();
  const fanActive =
    manualFanOverrideMode !== null && manualFanOverrideUntil > now
      ? {
          mode: manualFanOverrideMode,
          remainingMinutes: Math.max(
            1,
            Math.ceil((manualFanOverrideUntil - now) / 60_000),
          ),
          source: manualFanOverrideSource,
        }
      : null;
  const batteryActive =
    manualBatteryOverrideMode !== null && manualBatteryOverrideUntil > now
      ? {
          mode: manualBatteryOverrideMode,
          remainingMinutes: Math.max(
            1,
            Math.ceil((manualBatteryOverrideUntil - now) / 60_000),
          ),
          source: manualBatteryOverrideSource,
        }
      : null;
  return { fan: fanActive, battery: batteryActive };
}

export async function setFanMode(
  mode: FanMode,
  options?: {
    isManual?: boolean;
    durationMinutes?: number;
    source?: "chat" | "panel" | "ghelper";
  },
) {
  const value = mode === "performance" ? 2 : 0;
  await setAsusDevice(ASUS_DEVICE.thermalPolicyVivo, value);
  lastAppliedFanMode = mode;
  lastFanChangeAt = Date.now();
  saveHardwareState();
  if (automationSettings.ghelperSyncEnabled && options?.source !== "ghelper") {
    syncStateToGHelperConfig({ fanMode: mode });
  }
  syncStateToMyAsusIni({ fanMode: mode });
  if (options?.isManual) {
    const mins = Math.max(
      5,
      Math.min(
        720,
        Math.round(options.durationMinutes ?? DEFAULT_MANUAL_FAN_OVERRIDE_MINUTES),
      ),
    );
    manualFanOverrideMode = mode;
    manualFanOverrideSource = options.source ?? "panel";
    manualFanOverrideUntil = Date.now() + mins * 60_000;
    lastAction = `Fan diubah ke ${mode === "performance" ? "Performance" : "Standard"} sesuai permintaan Anda (${mins} mnt, lalu balik otomatis).`;
  } else {
    lastAction =
      mode === "performance"
        ? "Fan diubah ke Performance."
        : "Fan dikembalikan ke Standard.";
  }
  lastError = "";
}

export async function setBatteryMode(
  mode: BatteryMode,
  isManual = false,
  durationMinutes?: number,
  source: "chat" | "panel" | "ghelper" = "panel",
) {
  const value = mode === "lifespan" ? 60 : mode === "balanced" ? 80 : 100;
  await setAsusDevice(ASUS_DEVICE.batteryLimit, value);
  lastAppliedBatteryMode = mode;
  saveHardwareState();
  if (automationSettings.ghelperSyncEnabled && source !== "ghelper") {
    syncStateToGHelperConfig({ batteryMode: mode });
  }
  syncStateToMyAsusIni({ batteryMode: mode });
  if (isManual) {
    const mins = Math.max(
      5,
      Math.min(
        720,
        Math.round(durationMinutes ?? DEFAULT_MANUAL_BATTERY_OVERRIDE_MINUTES),
      ),
    );
    manualBatteryOverrideMode = mode;
    manualBatteryOverrideSource = source;
    manualBatteryOverrideUntil = Date.now() + mins * 60_000;
    if (mode === "full") {
      manualFullOverrideUntil = manualBatteryOverrideUntil;
      batteryFullReachedAt = null;
      batteryFullNotified = false;
    } else {
      manualFullOverrideUntil = 0;
      batteryFullReachedAt = null;
      batteryFullNotified = false;
    }
    const label =
      mode === "lifespan"
        ? "Maximum Lifespan (60%)"
        : mode === "balanced"
          ? "Balanced (80%)"
          : "Full Capacity (100%)";
    lastAction = `Baterai diubah ke ${label} sesuai permintaan Anda (${mins} mnt, lalu balik otomatis).`;
  } else {
    if (mode !== "full") {
      batteryFullReachedAt = null;
      batteryFullNotified = false;
    }
    lastAction = `Battery Health Charging diubah ke ${value}%.`;
  }
  lastError = "";
}

export function restoreAutoControl(
  target: "all" | "fan" | "battery" = "all",
) {
  if (target === "all" || target === "fan") {
    manualFanOverrideUntil = 0;
    manualFanOverrideMode = null;
  }
  if (target === "all" || target === "battery") {
    manualBatteryOverrideUntil = 0;
    manualBatteryOverrideMode = null;
    manualFullOverrideUntil = 0;
  }
  if (target === "all") {
    manualRefreshOverrideHz = null;
    manualRefreshOverrideUntil = 0;
    lastAutoRefreshPowerState = null;
    void evaluateAutoRefreshRate(true);
  }
  const scopeLabel =
    target === "fan"
      ? "Kipas"
      : target === "battery"
        ? "Baterai"
        : "Kipas & Baterai";
  lastAction = `🔄 ${scopeLabel} dikembalikan ke mode otomatis penuh Omni.`;
  lastError = "";
  addDecision(lastAction);
  lastFullHardwareCycleAt = 0;
  void runAutomationCycle();
  return {
    message: lastAction,
    activeOverrides: getActiveOverridesSnapshot(),
  };
}

function getBatteryFullCountdownMinutes(): number | null {
  if (
    batteryFullReachedAt === null ||
    automationSettings.batteryFullHoldMinutes <= 0
  ) {
    return null;
  }
  const target =
    batteryFullReachedAt + automationSettings.batteryFullHoldMinutes * 60_000;
  const remainingMs = target - Date.now();
  return remainingMs <= 0 ? 0 : Math.ceil(remainingMs / 60_000);
}

let cachedSystemStatus: SystemStatus | null = null;
let lastSystemStatusReadAt = 0;
let pendingSystemStatusRead: Promise<SystemStatus> | null = null;
const SYSTEM_STATUS_CACHE_TTL_MS = 10_000;

export async function getSystemStatus(
  recordSamsungSample = false,
): Promise<SystemStatus> {
  const now = Date.now();
  if (
    !recordSamsungSample &&
    cachedSystemStatus &&
    now - lastSystemStatusReadAt < SYSTEM_STATUS_CACHE_TTL_MS
  ) {
    return cachedSystemStatus;
  }
  if (pendingSystemStatusRead) {
    return pendingSystemStatusRead;
  }

  const task = (async () => {
    try {
      const [
        libreHardware,
        windowsHardware,
        topMemoryProcesses,
        batteryPercent,
        isAdmin,
        ghelperStatus,
        displayInfo,
        aiStudioCameraStatus,
      ] = await Promise.all([
        readLibreHardwareMonitor(),
        readWindowsHardware(),
        readTopMemoryProcesses(),
        readBatteryPercent(),
        isProcessElevated(),
        getGHelperStatus(automationSettings.ghelperSyncEnabled),
        readDisplayRefreshInfo(),
        getAiStudioCameraStatus(),
      ]);

      // Periodically sync real ASUS EC state when running as Admin (catches MyASUS changes)
      if (isAdmin) {
        await syncHardwareStateFromAsusWmi(false);
      }

      // Only read fallback ACPI temperature if LibreHardwareMonitor is not providing it
      const fallbackTemperature =
        libreHardware.cpuTemperatureCelsius !== null
          ? { celsius: null, source: "Sensor tidak tersedia" }
          : await readTemperature();

      const temperature =
        libreHardware.cpuTemperatureCelsius !== null
          ? {
              celsius: libreHardware.cpuTemperatureCelsius,
              source: libreHardware.source,
            }
          : fallbackTemperature;

      const totalMemory = os.totalmem();
      const freeMemory = os.freemem();
      const osMemoryUsedPercent = Math.round(
        ((totalMemory - freeMemory) / totalMemory) * 100,
      );
      const nativeCpuLoad = sampleNativeCpuLoadPercent();
      const effectiveCpuLoad =
        libreHardware.cpuLoadPercent !== null
          ? libreHardware.cpuLoadPercent
          : nativeCpuLoad;
      const effectiveGpuLoad =
        windowsHardware.gpuLoadPercent ?? libreHardware.gpuLoadPercent;
      const effectiveRamPercent =
        libreHardware.memoryLoadPercent === null
          ? osMemoryUsedPercent
          : Math.round(libreHardware.memoryLoadPercent);
      const onBattery = powerMonitor.isOnBatteryPower();
      const samsungMagician = await getSamsungMagicianStatus(
        libreHardware,
        automationSettings,
        onBattery,
        recordSamsungSample,
      );

      const workload = classifyWorkload({
        cpuLoadPercent: effectiveCpuLoad,
        gpuLoadPercent: effectiveGpuLoad,
        memoryUsedPercent: effectiveRamPercent,
        temperatureCelsius: temperature.celsius,
        topMemoryProcesses,
        heavyLoadAppThreshold: automationSettings.heavyLoadAppThreshold,
      });

      const status: SystemStatus = {
        temperatureCelsius: temperature.celsius,
        temperatureSource: temperature.source,
        hardwareMonitorConnected: libreHardware.connected,
        cpuLoadPercent: effectiveCpuLoad,
        gpuName: windowsHardware.gpuName,
        gpuTemperatureCelsius: libreHardware.gpuTemperatureCelsius,
        gpuLoadPercent: effectiveGpuLoad,
        gpuSharedMemoryUsedMb: windowsHardware.gpuSharedMemoryUsedMb,
        gpuSharedMemoryTotalMb: windowsHardware.gpuSharedMemoryTotalMb,
        fanRpm: windowsHardware.fanRpm ?? libreHardware.fanRpm,
        fanSource:
          windowsHardware.fanRpm !== null
            ? windowsHardware.fanSource
            : libreHardware.fanRpm !== null
              ? libreHardware.source
              : windowsHardware.fanSource,
        memoryUsedPercent: effectiveRamPercent,
        memoryAvailableMb: Math.round(freeMemory / 1024 / 1024),
        onBattery,
        batteryPercent,
        fanMode: getFanMode(),
        batteryMode: getBatteryMode(),
        workloadState: workload.state,
        workloadSummary: workload.summary,
        heavyAppCount: workload.heavyAppCount,
        batteryFullCountdownMinutes: getBatteryFullCountdownMinutes(),
        pendingBatteryRule: pendingBatteryTargetChecker?.() ?? null,
        isAdmin,
        activeOverrides: getActiveOverridesSnapshot(),
        ghelper: ghelperStatus,
        display: {
          ...displayInfo,
          autoRefreshRateEnabled: automationSettings.autoRefreshRateEnabled,
          manualOverrideHz:
            manualRefreshOverrideHz !== null &&
            manualRefreshOverrideUntil > Date.now()
              ? manualRefreshOverrideHz
              : null,
        },
        aiStudioCamera: aiStudioCameraStatus,
        samsungMagician,
        automationEnabled: automationSettings.enabled,
        lastAction,
        lastError,
        topMemoryProcesses: topMemoryProcesses.slice(0, 6),
        updatedAt: new Date().toISOString(),
      };

      cachedSystemStatus = status;
      lastSystemStatusReadAt = Date.now();
      return status;
    } finally {
      pendingSystemStatusRead = null;
    }
  })();

  pendingSystemStatusRead = task;
  return task;
}

async function evaluateAutoBatteryOnFull(
  batteryPercent: number | null,
  onBattery: boolean,
  currentMode: BatteryMode,
  isFullyCharged = false,
) {
  if (!automationSettings.autoBatteryProtectionEnabled) return;
  // Never compete with an active user-scheduled battery target rule (e.g. >= 98% or >= 100% + delay)
  if (pendingBatteryTargetChecker?.()) return;

  if (onBattery || currentMode !== "full" || batteryPercent === null) {
    if (batteryPercent !== null && batteryPercent < 98) {
      batteryFullReachedAt = null;
      batteryFullNotified = false;
    }
    return;
  }

  const reachedFull =
    batteryPercent >= 100 || (isFullyCharged && batteryPercent >= 99);
  if (!reachedFull) {
    if (batteryPercent < 98) {
      batteryFullReachedAt = null;
      batteryFullNotified = false;
    }
    return;
  }

  // Battery reached 100% while in Full Capacity mode!
  const holdMinutes = automationSettings.batteryFullHoldMinutes;
  const now = Date.now();

  // Respect explicit user Full Capacity override window until it expires
  if (manualFullOverrideUntil > now) {
    return;
  }

  if (holdMinutes <= 0) {
    await setBatteryMode("balanced", false);
    lastBatteryAutoChangeAt = now;
    const msg =
      "🔋 Baterai mencapai 100% — otomatis pindah ke Balanced Mode (80%) agar kesehatan baterai terjaga.";
    lastAction = msg;
    addDecision(msg);
    emitSystemNotice(msg);
    return;
  }

  if (batteryFullReachedAt === null) {
    batteryFullReachedAt = now;
    batteryFullNotified = false;
  }

  const elapsedMs = now - batteryFullReachedAt;
  if (elapsedMs >= holdMinutes * 60_000) {
    await setBatteryMode("balanced", false);
    lastBatteryAutoChangeAt = now;
    const msg = `🔋 Baterai sudah 100% selama ${holdMinutes} menit — otomatis pindah ke Balanced Mode (80%).`;
    lastAction = msg;
    addDecision(msg);
    emitSystemNotice(msg);
  } else if (!batteryFullNotified) {
    batteryFullNotified = true;
    const msg = `⏳ Baterai mencapai 100%. Akan otomatis pindah ke Balanced Mode (80%) dalam ${holdMinutes} menit.`;
    lastAction = msg;
    emitSystemNotice(msg);
  }
}

async function runAutomationCycle() {
  if (
    !automationSettings.enabled &&
    !automationSettings.autoBatteryProtectionEnabled &&
    !automationSettings.memoryCleanupEnabled &&
    !automationSettings.samsungAutomationEnabled &&
    !automationSettings.samsungPerformanceNotificationsEnabled
  ) {
    return;
  }

  const now = Date.now();

  // Catch any external G-Helper changes even if fs.watch missed an event
  if (automationSettings.ghelperSyncEnabled) {
    const ext = pollGHelperExternalChange();
    if (ext) {
      handleGHelperExternalChange(ext);
    }
  }

  // Expire manual display refresh override and enforce auto 60/120 Hz if power state changed
  if (manualRefreshOverrideUntil > 0 && now >= manualRefreshOverrideUntil) {
    manualRefreshOverrideUntil = 0;
    manualRefreshOverrideHz = null;
    lastAutoRefreshPowerState = null;
  }
  void evaluateAutoRefreshRate(false);

  // Auto-return expired temporary user overrides back to full autonomous control
  if (manualFanOverrideUntil > 0 && now >= manualFanOverrideUntil) {
    manualFanOverrideUntil = 0;
    manualFanOverrideMode = null;
    const msg = "🔄 Durasi mode kipas manual selesai — kembali ke kontrol otomatis Omni.";
    lastAction = msg;
    addDecision(msg);
    emitSystemNotice(msg);
  }
  if (manualBatteryOverrideUntil > 0 && now >= manualBatteryOverrideUntil) {
    manualBatteryOverrideUntil = 0;
    manualBatteryOverrideMode = null;
    manualFullOverrideUntil = 0;
    const msg = "🔄 Durasi mode baterai manual selesai — kembali ke proteksi otomatis Omni.";
    lastAction = msg;
    addDecision(msg);
    emitSystemNotice(msg);
  }

  // Tier 1: Zero-cost native OS checks (0 PowerShell spawns, 0ms overhead)
  const totalMemory = os.totalmem();
  const freeMemory = os.freemem();
  const quickMemPercent = Math.round(
    ((totalMemory - freeMemory) / totalMemory) * 100,
  );
  const quickCpuPercent = sampleNativeCpuLoadPercent();
  const onBattery = powerMonitor.isOnBatteryPower();
  const currentBatteryMode = getBatteryMode();
  const currentFanMode = getFanMode();

  // Lightweight battery-full protection check (skipped while a user chat battery target rule is active!)
  const pendingBatteryRule = pendingBatteryTargetChecker?.() ?? null;
  if (
    !pendingBatteryRule &&
    automationSettings.autoBatteryProtectionEnabled &&
    !onBattery &&
    currentBatteryMode === "full" &&
    now - lastBatteryGuardPollAt >= BATTERY_GUARD_POLL_MS
  ) {
    lastBatteryGuardPollAt = now;
    try {
      const batState = await readBatteryState(true);
      await evaluateAutoBatteryOnFull(
        batState.percent,
        onBattery,
        currentBatteryMode,
        batState.isFullyCharged,
      );
    } catch (error) {
      lastError =
        error instanceof Error
          ? error.message
          : "Proteksi baterai otomatis gagal.";
    }
  }

  // Decide whether Tier 2 full hardware telemetry is needed right now
  const highNativeLoad = quickCpuPercent >= 35 || quickMemPercent >= 72;
  const fanNeedsCoolCheck =
    automationSettings.enabled && currentFanMode === "performance";
  const ramHitWarning =
    automationSettings.memoryCleanupEnabled &&
    quickMemPercent >= automationSettings.memoryWarningPercent;
  const gpuHeartbeatDue =
    !onBattery &&
    (automationSettings.enabled ||
      (automationSettings.autoBatteryProtectionEnabled &&
        automationSettings.batteryBalancedOnHeavyLoad &&
        getBatteryMode() === "full")) &&
    now - lastFullHardwareCycleAt >= GPU_HEARTBEAT_MS;

  const needsFullTelemetry =
    highNativeLoad ||
    fanNeedsCoolCheck ||
    ramHitWarning ||
    automationSettings.samsungAutomationEnabled ||
    gpuHeartbeatDue;

  if (!needsFullTelemetry) {
    heavyLoadStreak = 0;
    return;
  }

  lastFullHardwareCycleAt = now;
  const status = await getSystemStatus(true);
  const fanCooldownElapsed = now - lastFanChangeAt > 120_000;
  const batteryCooldownElapsed =
    now - lastBatteryAutoChangeAt > BATTERY_AUTO_COOLDOWN_MS;
  const memoryCleanupCooldownElapsed =
    now - lastMemoryCleanupAt > MEMORY_CLEANUP_COOLDOWN_MS;

  const isHeavyOrGaming =
    status.workloadState === "gaming" || status.workloadState === "heavy";
  if (isHeavyOrGaming) {
    heavyLoadStreak += 1;
    calmLoadStreak = 0;
  } else {
    calmLoadStreak += 1;
    heavyLoadStreak = 0;
  }

  try {
    // 1. Auto Battery Protection (skipped while user has an active battery target rule like >= 98% / 100%!)
    const activeTargetRule = pendingBatteryTargetChecker?.() ?? null;
    if (
      !activeTargetRule &&
      automationSettings.autoBatteryProtectionEnabled &&
      !status.onBattery &&
      status.batteryMode === "full"
    ) {
      await evaluateAutoBatteryOnFull(
        status.batteryPercent,
        status.onBattery,
        status.batteryMode,
        cachedBatteryState.isFullyCharged,
      );

      // Re-check mode in case battery-full check just switched it
      if (
        getBatteryMode() === "full" &&
        automationSettings.batteryBalancedOnHeavyLoad &&
        isHeavyOrGaming &&
        heavyLoadStreak >= 2 &&
        batteryCooldownElapsed &&
        now >= manualFullOverrideUntil &&
        now >= manualBatteryOverrideUntil
      ) {
        await setBatteryMode("balanced", false);
        lastBatteryAutoChangeAt = now;
        const msg = `🔋 ${status.workloadSummary} — baterai otomatis dipindahkan dari Full Capacity ke Balanced Mode (80%) agar lebih dingin & awet.`;
        lastAction = msg;
        addDecision(msg);
        emitSystemNotice(msg);
      }
    }

    // 2. Adaptive Fan Control (respects temporary user override unless critical thermal >= 93°C)
    const fanManualOverrideActive =
      manualFanOverrideUntil > 0 && now < manualFanOverrideUntil;
    const criticalThermalEmergency =
      status.temperatureCelsius !== null &&
      status.temperatureCelsius >= CRITICAL_THERMAL_OVERRIDE_C;
    const tempHot =
      status.temperatureCelsius !== null &&
      status.temperatureCelsius >= automationSettings.hotTemperature;
    const workloadNeedsPerfFan =
      automationSettings.adaptiveFanByWorkload &&
      isHeavyOrGaming &&
      heavyLoadStreak >= 2;

    if (
      automationSettings.enabled &&
      (!fanManualOverrideActive || criticalThermalEmergency) &&
      (tempHot || workloadNeedsPerfFan) &&
      status.fanMode !== "performance" &&
      fanCooldownElapsed
    ) {
      if (criticalThermalEmergency) {
        manualFanOverrideUntil = 0;
        manualFanOverrideMode = null;
      }
      await setFanMode("performance", { isManual: false });
      const reason = tempHot
        ? `Suhu CPU ${status.temperatureCelsius?.toFixed(0)}°C`
        : status.workloadSummary;
      const msg = `🌀 ${reason} — kipas otomatis ditingkatkan ke mode Performance.`;
      lastAction = msg;
      addDecision(msg);
      emitSystemNotice(msg);
    } else if (
      automationSettings.enabled &&
      !fanManualOverrideActive &&
      status.fanMode !== "standard" &&
      fanCooldownElapsed &&
      !isHeavyOrGaming &&
      calmLoadStreak >= 2 &&
      (status.temperatureCelsius === null ||
        status.temperatureCelsius <= automationSettings.normalTemperature) &&
      (status.cpuLoadPercent === null || status.cpuLoadPercent <= 45) &&
      (status.gpuLoadPercent === null || status.gpuLoadPercent <= 25)
    ) {
      await setFanMode("standard", { isManual: false });
      const msg = "🍃 Beban kerja & suhu kembali normal — kipas otomatis dikembalikan ke mode Standard.";
      lastAction = msg;
      addDecision(msg);
      emitSystemNotice(msg);
    }

    // 3. Safe Memory Cleanup (paused during Gaming so games don't stutter!)
    if (
      automationSettings.memoryCleanupEnabled &&
      status.workloadState !== "gaming" &&
      status.memoryUsedPercent >= automationSettings.memoryWarningPercent &&
      memoryCleanupCooldownElapsed
    ) {
      await freeUpMemory();
    } else if (
      status.memoryUsedPercent >= automationSettings.memoryWarningPercent
    ) {
      const largest = status.topMemoryProcesses[0];
      lastAction = largest
        ? `RAM tinggi. Proses terbesar: ${largest.name} (${largest.memoryMb} MB).`
        : "RAM tinggi. Periksa aplikasi yang tidak digunakan.";
    }

    // 4. Samsung Magician SSD Automation
    const samsungAction = await runSamsungMagicianAutomation(
      status.samsungMagician,
    );
    if (samsungAction) {
      lastAction = samsungAction;
    }

    // 5. Autonomous Hardware Longevity & Thermal Care Tracking (zero extra PowerShell!)
    const careAdvisory = recordThermalTelemetryAndAdvise({
      tempC: status.temperatureCelsius,
      cpuLoadPercent: status.cpuLoadPercent,
      workloadState: status.workloadState,
      batteryMode: status.batteryMode,
      onBattery: status.onBattery,
    });
    if (careAdvisory) {
      addDecision(careAdvisory);
      emitSystemNotice(careAdvisory);
    }
  } catch (error) {
    lastError =
      error instanceof Error
        ? error.message
        : "Otomatisasi sistem gagal.";
  }
}

function restartAutomationTimer() {
  if (automationTimer) clearInterval(automationTimer);
  automationTimer = setInterval(
    () => void runAutomationCycle(),
    automationSettings.checkIntervalSeconds * 1000,
  );
}

function handleGHelperExternalChange(change: GHelperExternalChange) {
  if (!automationSettings.ghelperSyncEnabled) return;
  const parts: string[] = [];

  if (change.fanMode && change.fanMode !== lastAppliedFanMode) {
    lastAppliedFanMode = change.fanMode;
    lastFanChangeAt = Date.now();
    manualFanOverrideMode = change.fanMode;
    manualFanOverrideSource = "ghelper";
    manualFanOverrideUntil =
      Date.now() + DEFAULT_MANUAL_FAN_OVERRIDE_MINUTES * 60_000;
    syncStateToMyAsusIni({ fanMode: change.fanMode });
    parts.push(
      `Kipas → ${change.fanMode === "performance" ? "Performance" : "Standard"} (${DEFAULT_MANUAL_FAN_OVERRIDE_MINUTES} mnt)`,
    );
  }

  if (change.batteryMode && change.batteryMode !== lastAppliedBatteryMode) {
    lastAppliedBatteryMode = change.batteryMode;
    manualBatteryOverrideMode = change.batteryMode;
    manualBatteryOverrideSource = "ghelper";
    manualBatteryOverrideUntil =
      Date.now() + DEFAULT_MANUAL_BATTERY_OVERRIDE_MINUTES * 60_000;
    if (change.batteryMode === "full") {
      manualFullOverrideUntil = manualBatteryOverrideUntil;
    } else {
      manualFullOverrideUntil = 0;
      batteryFullReachedAt = null;
      batteryFullNotified = false;
    }
    syncStateToMyAsusIni({ batteryMode: change.batteryMode });
    const batLabel =
      change.batteryMode === "lifespan"
        ? "60% Lifespan"
        : change.batteryMode === "balanced"
          ? "80% Balanced"
          : "100% Full";
    parts.push(
      `Baterai → ${batLabel} (${DEFAULT_MANUAL_BATTERY_OVERRIDE_MINUTES} mnt)`,
    );
  }

  if (parts.length > 0) {
    saveHardwareState();
    cachedSystemStatus = null;
    const msg = `🔗 Sinkron dari G-Helper: ${parts.join(" · ")} (MyASUS & Omni ikut tersinkron).`;
    lastAction = msg;
    lastError = "";
    addDecision(msg);
    emitSystemNotice(msg);
  }
}

async function evaluateAutoRefreshRate(force = false) {
  if (!automationSettings.autoRefreshRateEnabled) return;
  if (manualRefreshOverrideUntil > Date.now()) return;

  const onBattery = powerMonitor.isOnBatteryPower();
  if (!force && lastAutoRefreshPowerState === onBattery) return;
  lastAutoRefreshPowerState = onBattery;

  try {
    const info = await readDisplayRefreshInfo(false);
    if (info.supportedHz.length < 2) return;
    const minHz = Math.min(...info.supportedHz);
    const maxHz = Math.max(...info.supportedHz);
    const targetHz = onBattery ? minHz : maxHz;
    if (info.currentHz === targetHz) return;

    const res = await applyDisplayRefreshRate(
      targetHz,
      automationSettings.ghelperSyncEnabled,
    );
    if (res.changed) {
      cachedSystemStatus = null;
      const msg = onBattery
        ? `🖥️ Mode Baterai — refresh rate otomatis turun ke ${res.currentHz} Hz agar baterai OLED lebih hemat.`
        : `⚡ Adaptor AC terhubung — refresh rate otomatis naik ke ${res.currentHz} Hz untuk tampilan ultra mulus.`;
      lastAction = msg;
      addDecision(msg);
      emitSystemNotice(msg);
    }
  } catch {
    // Never interrupt automation cycle on display refresh error
  }
}

export async function setDisplayRefreshRateControl(
  targetHz: number,
  options?: { isManual?: boolean; durationMinutes?: number },
) {
  const res = await applyDisplayRefreshRate(
    targetHz,
    automationSettings.ghelperSyncEnabled,
  );
  if (options?.isManual !== false) {
    const mins = Math.max(
      5,
      Math.min(720, Math.round(options?.durationMinutes ?? 60)),
    );
    manualRefreshOverrideHz = res.currentHz;
    manualRefreshOverrideUntil = Date.now() + mins * 60_000;
    lastAction = `🖥️ ${res.message} (manual ${mins} mnt, lalu balik auto 60/120 Hz).`;
  } else {
    lastAction = `🖥️ ${res.message}`;
  }
  lastError = "";
  cachedSystemStatus = null;
  return res;
}

export async function syncNowWithGHelper(): Promise<{
  message: string;
  fanMode: FanMode;
  batteryMode: BatteryMode;
}> {
  const wmi = await syncHardwareStateFromAsusWmi(true);
  const fanMode = wmi.fanMode ?? getFanMode();
  const batteryMode = wmi.batteryMode ?? getBatteryMode();
  const display = await readDisplayRefreshInfo(true);

  if (automationSettings.ghelperSyncEnabled) {
    syncStateToGHelperConfig({
      fanMode,
      batteryMode,
      refreshRateHz: display.currentHz || undefined,
    });
  }
  syncStateToMyAsusIni({ fanMode, batteryMode });
  cachedSystemStatus = null;

  const batPct =
    batteryMode === "lifespan" ? "60%" : batteryMode === "balanced" ? "80%" : "100%";
  const msg = `🔗 Sinkronisasi 3 arah selesai (Omni ↔ G-Helper ↔ MyASUS): Fan ${fanMode === "performance" ? "Performance" : "Standard"}, Baterai ${batPct}${display.currentHz ? `, Layar ${display.currentHz} Hz` : ""}.`;
  lastAction = msg;
  lastError = "";
  return { message: msg, fanMode, batteryMode };
}

export async function openGHelper() {
  const msg = await openGHelperApp();
  lastAction = msg;
  lastError = "";
  cachedSystemStatus = null;
  return msg;
}

export async function openAiStudioCamera() {
  const msg = await openAiStudioCameraApp();
  lastAction = msg;
  lastError = "";
  cachedSystemStatus = null;
  return msg;
}

export function shutdownSystemControl() {
  if (automationTimer) {
    clearInterval(automationTimer);
    automationTimer = null;
  }
  stopGHelperConfigWatcher();
}

export function initializeSystemControl() {
  loadSettings();
  loadHardwareState();
  // Prime CPU baseline without spawning heavy PowerShell at boot!
  sampleNativeCpuLoadPercent();
  void syncHardwareStateFromAsusWmi(true);
  if (automationSettings.ghelperSyncEnabled) {
    startGHelperConfigWatcher((change) => handleGHelperExternalChange(change));
  }
  if (!powerMonitorBound) {
    powerMonitorBound = true;
    powerMonitor.on("on-ac", () => {
      void evaluateAutoRefreshRate(true);
    });
    powerMonitor.on("on-battery", () => {
      void evaluateAutoRefreshRate(true);
    });
  }
  void evaluateAutoRefreshRate(true);
  restartAutomationTimer();
}

export function getAutomationSettings() {
  return automationSettings;
}

export function saveAutomationSettings(input: Partial<AutomationSettings>) {
  automationSettings = sanitizeSettings(input);
  fs.writeFileSync(
    getSettingsFile(),
    JSON.stringify(automationSettings, null, 2),
  );
  if (automationSettings.ghelperSyncEnabled) {
    startGHelperConfigWatcher((change) => handleGHelperExternalChange(change));
  } else {
    stopGHelperConfigWatcher();
  }
  lastAutoRefreshPowerState = null;
  void evaluateAutoRefreshRate(true);
  restartAutomationTimer();
  void runAutomationCycle();
  return automationSettings;
}

export async function openMyAsus() {
  await shell.openExternal(
    "shell:AppsFolder\\B9ECED6F.ASUSPCAssistant_qmba6cd70vzyy!App",
  );
}

export async function openSamsungMagicianApp() {
  await openSamsungMagician();
  lastAction = "Samsung Magician dibuka.";
  lastError = "";
}

export async function setSamsungMode(mode: SamsungMode) {
  try {
    await setSamsungMagicianMode(mode);
    lastAction = `Permintaan mode Samsung Magician: ${mode}.`;
    lastError = "";
  } catch (error) {
    lastError =
      error instanceof Error
        ? error.message
        : "Mode Samsung Magician gagal diubah.";
    throw error;
  }
}
