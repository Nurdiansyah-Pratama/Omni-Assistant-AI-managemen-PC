import { shell } from "electron";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const POWERSHELL = path.join(
  process.env.WINDIR ?? "C:\\Windows",
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);

const MYASUS_UWP_VALUE_INI = "C:\\ProgramData\\ASUS\\MyASUS\\UWPValue.ini";

export type BridgeFanMode = "standard" | "performance";
export type BridgeBatteryMode = "full" | "balanced" | "lifespan";

export interface GHelperConfigData {
  performance_mode?: number;
  charge_limit?: number;
  charge_full?: number;
  frequency?: number;
  screen_auto?: number;
  [key: string]: unknown;
}

export interface GHelperSyncStatus {
  installed: boolean;
  running: boolean;
  syncEnabled: boolean;
  exePath: string | null;
  configPath: string;
  performanceMode: number | null;
  chargeLimit: number | null;
  lastSyncAt: string | null;
  lastSyncDirection: "omni->ghelper" | "ghelper->omni" | "wmi" | null;
}

export interface DisplayRefreshStatus {
  width: number;
  height: number;
  currentHz: number;
  supportedHz: number[];
  autoRefreshRateEnabled: boolean;
  manualOverrideHz: number | null;
}

export interface AiStudioCameraStatus {
  installed: boolean;
  running: boolean;
  exePath: string | null;
}

export interface GHelperExternalChange {
  fanMode?: BridgeFanMode;
  batteryMode?: BridgeBatteryMode;
  rawPerformanceMode?: number;
  rawChargeLimit?: number;
}

const DISPLAY_HELPER_CS = `
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class OmniDisplayWin32 {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DEVMODE {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
    public short dmSpecVersion, dmDriverVersion, dmSize, dmDriverExtra;
    public int dmFields, dmPositionX, dmPositionY, dmDisplayOrientation, dmDisplayFixedOutput;
    public short dmColor, dmDuplex, dmYResolution, dmTTOption, dmCollate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
    public short dmLogPixels;
    public int dmBitsPerPel, dmPelsWidth, dmPelsHeight, dmDisplayFlags, dmDisplayFrequency;
    public int dmICMMethod, dmICMIntent, dmMediaType, dmDitherType, dmReserved1, dmReserved2, dmPanningWidth, dmPanningHeight;
  }

  private const int ENUM_CURRENT_SETTINGS = -1;
  private const int DM_DISPLAYFREQUENCY = 0x00400000;
  private const int CDS_UPDATEREGISTRY = 0x00000001;
  private const int DISP_CHANGE_SUCCESSFUL = 0;

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  private static extern bool EnumDisplaySettings(string dev, int modeNum, ref DEVMODE dm);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  private static extern int ChangeDisplaySettingsEx(string lpszDeviceName, ref DEVMODE lpDevMode, IntPtr hwnd, int dwflags, IntPtr lParam);

  public static string GetInfoJson() {
    DEVMODE cur = new DEVMODE();
    cur.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE));
    if (!EnumDisplaySettings(null, ENUM_CURRENT_SETTINGS, ref cur)) {
      return "{\\"width\\":0,\\"height\\":0,\\"currentHz\\":0,\\"supportedHz\\":[]}";
    }
    var rates = new SortedSet<int>();
    for (int i = 0; i < 1000; i++) {
      DEVMODE m = new DEVMODE();
      m.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE));
      if (!EnumDisplaySettings(null, i, ref m)) break;
      if (m.dmPelsWidth == cur.dmPelsWidth && m.dmPelsHeight == cur.dmPelsHeight && m.dmBitsPerPel == cur.dmBitsPerPel) {
        if (m.dmDisplayFrequency >= 30 && m.dmDisplayFrequency <= 480) {
          rates.Add(m.dmDisplayFrequency);
        }
      }
    }
    return string.Format("{{\\"width\\":{0},\\"height\\":{1},\\"currentHz\\":{2},\\"supportedHz\\":[{3}]}}",
      cur.dmPelsWidth, cur.dmPelsHeight, cur.dmDisplayFrequency, string.Join(",", rates));
  }

  public static int SetRefreshRate(int targetHz) {
    DEVMODE cur = new DEVMODE();
    cur.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE));
    if (!EnumDisplaySettings(null, ENUM_CURRENT_SETTINGS, ref cur)) return -100;
    if (cur.dmDisplayFrequency == targetHz) return 0;

    DEVMODE best = new DEVMODE();
    bool found = false;
    for (int i = 0; i < 1000; i++) {
      DEVMODE m = new DEVMODE();
      m.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE));
      if (!EnumDisplaySettings(null, i, ref m)) break;
      if (m.dmPelsWidth == cur.dmPelsWidth &&
          m.dmPelsHeight == cur.dmPelsHeight &&
          m.dmBitsPerPel == cur.dmBitsPerPel &&
          m.dmDisplayFrequency == targetHz) {
        best = m;
        found = true;
        break;
      }
    }
    if (!found) return -200;
    best.dmFields |= DM_DISPLAYFREQUENCY;
    return ChangeDisplaySettingsEx(null, ref best, IntPtr.Zero, CDS_UPDATEREGISTRY, IntPtr.Zero);
  }
}
`;

async function runBridgePowerShell(script: string): Promise<string> {
  const { stdout } = await execFileAsync(
    POWERSHELL,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
    {
      windowsHide: true,
      timeout: 12_000,
      maxBuffer: 512 * 1024,
    },
  );
  return stdout.trim();
}

export function getGHelperConfigPath(): string {
  const appData =
    process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming");
  return path.join(appData, "GHelper", "config.json");
}

export function findGHelperExe(): string | null {
  const localAppData =
    process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
  const candidates = [
    path.join(localAppData, "Programs", "GHelper", "GHelper.exe"),
    path.join(localAppData, "GHelper", "GHelper.exe"),
    "C:\\Program Files\\GHelper\\GHelper.exe",
    "C:\\Tools\\GHelper\\GHelper.exe",
    path.join(os.homedir(), "Desktop", "GHelper.exe"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export function findAiStudioCameraExe(): string | null {
  const localAppData =
    process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
  const candidates = [
    path.join(
      os.homedir(),
      ".gemini",
      "antigravity",
      "scratch",
      "ai-studio-camera-native",
      "dist",
      "AI_Studio_Camera.exe",
    ),
    path.join(localAppData, "Programs", "AI_Studio_Camera", "AI_Studio_Camera.exe"),
    "D:\\Github\\AI-Studio-Camera\\dist\\AI_Studio_Camera.exe",
    path.join(os.homedir(), "Desktop", "AI_Studio_Camera.exe"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/**
 * Mapping verified against official seerge/g-helper AsusACPI.cs:
 *   G-Helper config.json `performance_mode`:
 *     0 = Balanced / Standard (ACPI VivoBookMode 0x00110019 = 0)
 *     1 = Turbo / Performance (ACPI VivoBookMode 0x00110019 = 2)
 *     2 = Silent / Whisper    (ACPI VivoBookMode 0x00110019 = 1)
 */
export function ghelperPerfToFanMode(perfMode: unknown): BridgeFanMode | null {
  const n = Number(perfMode);
  if (!Number.isFinite(n)) return null;
  if (n === 1 || n === 3) return "performance";
  if (n === 0 || n === 2) return "standard";
  return null;
}

export function fanModeToGHelperPerf(mode: BridgeFanMode): number {
  return mode === "performance" ? 1 : 0;
}

export function ghelperBatteryToMode(
  chargeLimit: unknown,
  chargeFull: unknown,
): BridgeBatteryMode | null {
  if (Number(chargeFull) === 1) return "full";
  const limit = Number(chargeLimit);
  if (!Number.isFinite(limit) || limit <= 0) return null;
  if (limit <= 65) return "lifespan";
  if (limit <= 85) return "balanced";
  return "full";
}

export function batteryModeToGHelperLimit(mode: BridgeBatteryMode): number {
  if (mode === "lifespan") return 60;
  if (mode === "balanced") return 80;
  return 100;
}

export function readGHelperConfig(): GHelperConfigData | null {
  try {
    const cfgPath = getGHelperConfigPath();
    if (!fs.existsSync(cfgPath)) return null;
    const raw = fs.readFileSync(cfgPath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object"
      ? (parsed as GHelperConfigData)
      : null;
  } catch {
    return null;
  }
}

let ignoreGHelperWatchUntil = 0;
let lastSyncAt: string | null = null;
let lastSyncDirection: "omni->ghelper" | "ghelper->omni" | "wmi" | null = null;
let lastObservedPerf: number | null = null;
let lastObservedLimit: number | null = null;
let lastObservedChargeFull: number | null = null;
let lastObservedMtimeMs = 0;
let configWatcher: fs.FSWatcher | null = null;
let watchDebounceTimer: NodeJS.Timeout | null = null;

/**
 * Safely merges updated keys into %APPDATA%\GHelper\config.json
 * without overwriting user's other G-Helper preferences (RGB, OLED profiles, etc.).
 */
export function syncStateToGHelperConfig(patch: {
  fanMode?: BridgeFanMode;
  batteryMode?: BridgeBatteryMode;
  refreshRateHz?: number;
}): boolean {
  const cfgPath = getGHelperConfigPath();
  if (!fs.existsSync(cfgPath)) return false;

  try {
    const current = readGHelperConfig() ?? {};
    let modified = false;

    if (patch.fanMode) {
      const targetPerf = fanModeToGHelperPerf(patch.fanMode);
      if (current.performance_mode !== targetPerf) {
        current.performance_mode = targetPerf;
        modified = true;
      }
      lastObservedPerf = targetPerf;
    }

    if (patch.batteryMode) {
      const targetLimit = batteryModeToGHelperLimit(patch.batteryMode);
      if (current.charge_limit !== targetLimit) {
        current.charge_limit = targetLimit;
        modified = true;
      }
      if (current.charge_full !== 0 && current.charge_full !== undefined) {
        current.charge_full = 0;
        modified = true;
      }
      lastObservedLimit = targetLimit;
      lastObservedChargeFull = 0;
    }

    if (
      typeof patch.refreshRateHz === "number" &&
      patch.refreshRateHz >= 30 &&
      current.frequency !== patch.refreshRateHz
    ) {
      current.frequency = patch.refreshRateHz;
      modified = true;
    }

    if (!modified) return true;

    ignoreGHelperWatchUntil = Date.now() + 2_500;
    fs.writeFileSync(cfgPath, JSON.stringify(current, null, 2), "utf8");
    try {
      lastObservedMtimeMs = fs.statSync(cfgPath).mtimeMs;
    } catch {}
    lastSyncAt = new Date().toISOString();
    lastSyncDirection = "omni->ghelper";
    return true;
  } catch {
    return false;
  }
}

/**
 * Best-effort sync of MyASUS UWPValue.ini so MyASUS UI reflects changes made by Omni or G-Helper.
 * Only succeeds silently when Omni runs with Administrator privileges.
 */
export function syncStateToMyAsusIni(patch: {
  fanMode?: BridgeFanMode;
  batteryMode?: BridgeBatteryMode;
}): boolean {
  try {
    if (!fs.existsSync(MYASUS_UWP_VALUE_INI)) return false;
    let content = fs.readFileSync(MYASUS_UWP_VALUE_INI, "utf8");
    let changed = false;

    if (patch.fanMode) {
      const val = patch.fanMode === "performance" ? 2 : 0;
      const re = /(\[FanProfile\][\s\S]*?value=)\d+/i;
      if (re.test(content)) {
        const next = content.replace(re, `$1${val}`);
        if (next !== content) {
          content = next;
          changed = true;
        }
      }
    }

    if (patch.batteryMode) {
      const val =
        patch.batteryMode === "lifespan"
          ? 60
          : patch.batteryMode === "balanced"
            ? 80
            : 100;
      const re = /(\[BatteryHealthCharging\][\s\S]*?value=)\d+/i;
      if (re.test(content)) {
        const next = content.replace(re, `$1${val}`);
        if (next !== content) {
          content = next;
          changed = true;
        }
      }
    }

    if (changed) {
      fs.writeFileSync(MYASUS_UWP_VALUE_INI, content, "utf8");
    }
    return true;
  } catch {
    // Non-admin or file locked by MyASUS — silently ignore (ACPI hardware is already updated)
    return false;
  }
}

export function pollGHelperExternalChange(): GHelperExternalChange | null {
  const now = Date.now();
  if (now < ignoreGHelperWatchUntil) return null;

  const cfgPath = getGHelperConfigPath();
  if (!fs.existsSync(cfgPath)) return null;

  try {
    const stat = fs.statSync(cfgPath);
    if (lastObservedMtimeMs > 0 && stat.mtimeMs === lastObservedMtimeMs) {
      return null;
    }
    lastObservedMtimeMs = stat.mtimeMs;
  } catch {
    return null;
  }

  const cfg = readGHelperConfig();
  if (!cfg) return null;

  const perf =
    typeof cfg.performance_mode === "number" ? cfg.performance_mode : null;
  const limit =
    typeof cfg.charge_limit === "number" ? cfg.charge_limit : null;
  const chargeFull =
    typeof cfg.charge_full === "number" ? cfg.charge_full : null;

  const change: GHelperExternalChange = {};
  let hasChange = false;

  if (perf !== null && lastObservedPerf !== null && perf !== lastObservedPerf) {
    const mapped = ghelperPerfToFanMode(perf);
    if (mapped) {
      change.fanMode = mapped;
      change.rawPerformanceMode = perf;
      hasChange = true;
    }
  }
  if (perf !== null) lastObservedPerf = perf;

  const limitChanged =
    limit !== null && lastObservedLimit !== null && limit !== lastObservedLimit;
  const fullChanged =
    chargeFull !== null &&
    lastObservedChargeFull !== null &&
    chargeFull !== lastObservedChargeFull;

  if (limitChanged || fullChanged) {
    const mapped = ghelperBatteryToMode(limit, chargeFull);
    if (mapped) {
      change.batteryMode = mapped;
      change.rawChargeLimit = chargeFull === 1 ? 100 : (limit ?? undefined);
      hasChange = true;
    }
  }
  if (limit !== null) lastObservedLimit = limit;
  if (chargeFull !== null) lastObservedChargeFull = chargeFull;

  if (hasChange) {
    lastSyncAt = new Date().toISOString();
    lastSyncDirection = "ghelper->omni";
    return change;
  }
  return null;
}

export function startGHelperConfigWatcher(
  onExternalChange: (change: GHelperExternalChange) => void,
) {
  stopGHelperConfigWatcher();

  // Prime initial baseline from current G-Helper config without firing false change
  const cfgPath = getGHelperConfigPath();
  const initial = readGHelperConfig();
  if (initial) {
    lastObservedPerf =
      typeof initial.performance_mode === "number"
        ? initial.performance_mode
        : null;
    lastObservedLimit =
      typeof initial.charge_limit === "number" ? initial.charge_limit : null;
    lastObservedChargeFull =
      typeof initial.charge_full === "number" ? initial.charge_full : null;
    try {
      lastObservedMtimeMs = fs.statSync(cfgPath).mtimeMs;
    } catch {}
  }

  const dir = path.dirname(cfgPath);
  if (!fs.existsSync(dir)) return;

  try {
    configWatcher = fs.watch(dir, (_eventType, filename) => {
      if (filename && filename.toLowerCase() !== "config.json") return;
      if (watchDebounceTimer) clearTimeout(watchDebounceTimer);
      watchDebounceTimer = setTimeout(() => {
        const diff = pollGHelperExternalChange();
        if (diff) {
          onExternalChange(diff);
        }
      }, 350);
    });
  } catch {
    // Fallback polling in runAutomationCycle still catches changes cleanly
  }
}

export function stopGHelperConfigWatcher() {
  if (watchDebounceTimer) {
    clearTimeout(watchDebounceTimer);
    watchDebounceTimer = null;
  }
  if (configWatcher) {
    try {
      configWatcher.close();
    } catch {}
    configWatcher = null;
  }
}

export function markWmiSyncTimestamp() {
  lastSyncAt = new Date().toISOString();
  lastSyncDirection = "wmi";
}

let cachedProcFlags = {
  ghelperRunning: false,
  aiStudioCameraRunning: false,
  sampledAt: 0,
};

async function readCompanionProcesses(force = false) {
  const now = Date.now();
  if (!force && now - cachedProcFlags.sampledAt < 12_000) {
    return cachedProcFlags;
  }
  try {
    const out = await runBridgePowerShell(`
      $gh = [bool](Get-Process -Name 'GHelper' -ErrorAction SilentlyContinue)
      $cam = [bool](Get-Process -Name 'AI_Studio_Camera' -ErrorAction SilentlyContinue)
      [pscustomobject]@{ gh = $gh; cam = $cam } | ConvertTo-Json -Compress
    `);
    const parsed = JSON.parse(out) as { gh?: boolean; cam?: boolean };
    cachedProcFlags = {
      ghelperRunning: Boolean(parsed.gh),
      aiStudioCameraRunning: Boolean(parsed.cam),
      sampledAt: Date.now(),
    };
  } catch {
    cachedProcFlags.sampledAt = Date.now();
  }
  return cachedProcFlags;
}

export async function getGHelperStatus(
  syncEnabled: boolean,
  force = false,
): Promise<GHelperSyncStatus> {
  const exePath = findGHelperExe();
  const cfgPath = getGHelperConfigPath();
  const cfg = readGHelperConfig();
  const procs = await readCompanionProcesses(force);
  return {
    installed: Boolean(exePath || cfg),
    running: procs.ghelperRunning,
    syncEnabled,
    exePath,
    configPath: cfgPath,
    performanceMode:
      typeof cfg?.performance_mode === "number" ? cfg.performance_mode : null,
    chargeLimit:
      cfg?.charge_full === 1
        ? 100
        : typeof cfg?.charge_limit === "number"
          ? cfg.charge_limit
          : null,
    lastSyncAt,
    lastSyncDirection,
  };
}

export async function getAiStudioCameraStatus(
  force = false,
): Promise<AiStudioCameraStatus> {
  const exePath = findAiStudioCameraExe();
  const procs = await readCompanionProcesses(force);
  return {
    installed: Boolean(exePath),
    running: procs.aiStudioCameraRunning,
    exePath,
  };
}

export async function openGHelperApp(): Promise<string> {
  const exePath = findGHelperExe();
  if (!exePath) {
    throw new Error(
      "G-Helper belum terdeteksi di %LOCALAPPDATA%\\Programs\\GHelper\\GHelper.exe.",
    );
  }
  const child = spawn(exePath, [], {
    cwd: path.dirname(exePath),
    detached: true,
    stdio: "ignore",
  });
  child.unref();
  cachedProcFlags.ghelperRunning = true;
  cachedProcFlags.sampledAt = Date.now();
  return "G-Helper dibuka / difokuskan.";
}

export async function openAiStudioCameraApp(): Promise<string> {
  const exePath = findAiStudioCameraExe();
  if (!exePath) {
    throw new Error(
      "AI_Studio_Camera.exe belum ditemukan. Pastikan sudah dibuild di folder ai-studio-camera-native\\dist.",
    );
  }
  const procs = await readCompanionProcesses(true);
  if (procs.aiStudioCameraRunning) {
    return "AI Studio Camera sudah sedang berjalan.";
  }
  const child = spawn(exePath, [], {
    cwd: path.dirname(exePath),
    detached: true,
    stdio: "ignore",
  });
  child.unref();
  cachedProcFlags.aiStudioCameraRunning = true;
  cachedProcFlags.sampledAt = Date.now();
  return "AI Studio Camera dibuka.";
}

export async function openGHelperConfigFolder(): Promise<void> {
  const dir = path.dirname(getGHelperConfigPath());
  if (fs.existsSync(dir)) {
    await shell.openPath(dir);
  }
}

/* ============================================================================
 * Native Windows Display Refresh Rate Engine (60 Hz <-> 120 Hz OLED)
 * ============================================================================ */

let cachedDisplayInfo: {
  width: number;
  height: number;
  currentHz: number;
  supportedHz: number[];
  sampledAt: number;
} = {
  width: 0,
  height: 0,
  currentHz: 0,
  supportedHz: [],
  sampledAt: 0,
};

export async function readDisplayRefreshInfo(force = false): Promise<{
  width: number;
  height: number;
  currentHz: number;
  supportedHz: number[];
}> {
  const now = Date.now();
  if (
    !force &&
    cachedDisplayInfo.currentHz > 0 &&
    now - cachedDisplayInfo.sampledAt < 20_000
  ) {
    return {
      width: cachedDisplayInfo.width,
      height: cachedDisplayInfo.height,
      currentHz: cachedDisplayInfo.currentHz,
      supportedHz: cachedDisplayInfo.supportedHz,
    };
  }

  try {
    const out = await runBridgePowerShell(`
Add-Type -TypeDefinition @'
${DISPLAY_HELPER_CS}
'@
[OmniDisplayWin32]::GetInfoJson()
`);
    if (out) {
      const parsed = JSON.parse(out) as {
        width?: number;
        height?: number;
        currentHz?: number;
        supportedHz?: number[];
      };
      cachedDisplayInfo = {
        width: Number(parsed.width) || 0,
        height: Number(parsed.height) || 0,
        currentHz: Number(parsed.currentHz) || 0,
        supportedHz: Array.isArray(parsed.supportedHz)
          ? parsed.supportedHz.map(Number).filter((n) => Number.isFinite(n) && n > 0)
          : [],
        sampledAt: Date.now(),
      };
    }
  } catch {
    cachedDisplayInfo.sampledAt = Date.now();
  }

  return {
    width: cachedDisplayInfo.width,
    height: cachedDisplayInfo.height,
    currentHz: cachedDisplayInfo.currentHz,
    supportedHz: cachedDisplayInfo.supportedHz,
  };
}

export async function applyDisplayRefreshRate(
  targetHz: number,
  syncGHelper = true,
): Promise<{
  changed: boolean;
  currentHz: number;
  supportedHz: number[];
  message: string;
}> {
  const info = await readDisplayRefreshInfo(true);
  if (info.supportedHz.length === 0) {
    throw new Error("Refresh rate layar internal tidak dapat dibaca.");
  }

  // Snap to closest supported rate if exact rate isn't listed (e.g. 59 vs 60)
  let resolvedHz = targetHz;
  if (!info.supportedHz.includes(targetHz)) {
    const near = info.supportedHz.find((r) => Math.abs(r - targetHz) <= 2);
    if (near) {
      resolvedHz = near;
    } else {
      throw new Error(
        `Refresh rate ${targetHz} Hz tidak didukung layar ini (tersedia: ${info.supportedHz.join(", ")} Hz).`,
      );
    }
  }

  if (info.currentHz === resolvedHz) {
    if (syncGHelper) {
      syncStateToGHelperConfig({ refreshRateHz: resolvedHz });
    }
    return {
      changed: false,
      currentHz: resolvedHz,
      supportedHz: info.supportedHz,
      message: `Layar sudah berada di ${resolvedHz} Hz.`,
    };
  }

  const out = await runBridgePowerShell(`
Add-Type -TypeDefinition @'
${DISPLAY_HELPER_CS}
'@
[OmniDisplayWin32]::SetRefreshRate(${resolvedHz})
`);
  const code = Number(out);
  if (code !== 0) {
    throw new Error(
      `Windows menolak perubahan refresh rate ke ${resolvedHz} Hz (kode ${code}).`,
    );
  }

  cachedDisplayInfo.currentHz = resolvedHz;
  cachedDisplayInfo.sampledAt = Date.now();
  if (syncGHelper) {
    syncStateToGHelperConfig({ refreshRateHz: resolvedHz });
  }

  return {
    changed: true,
    currentHz: resolvedHz,
    supportedHz: info.supportedHz,
    message: `Refresh rate layar diubah ke ${resolvedHz} Hz (${info.width}×${info.height}).`,
  };
}
