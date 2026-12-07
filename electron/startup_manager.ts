import { app, shell } from "electron";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const WINDIR = process.env.WINDIR ?? "C:\\Windows";
const REG_EXE = path.join(WINDIR, "System32", "reg.exe");
const SCHTASKS_EXE = path.join(WINDIR, "System32", "schtasks.exe");
const FLTMC_EXE = path.join(WINDIR, "System32", "fltmc.exe");
const NET_EXE = path.join(WINDIR, "System32", "net.exe");
const POWERSHELL_EXE = path.join(
  WINDIR,
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);

const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const APPROVED_KEY =
  "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run";
const STARTUP_VALUE_NAME = "Omni Assistant";
const ELEVATED_TASK_NAME = "OmniAssistantAutoStart";
const STARTUP_ARGS = ["--startup"];
const CONFIG_FILE_NAME = "startup-config.json";

interface StartupConfig {
  userDisabledStartup?: boolean;
  elevatedTaskInstalledForPath?: string | null;
  elevatedTaskRegisteredAt?: string | null;
}

export interface StartupAppStatus {
  enabled: boolean;
  mode: "elevated_task" | "registry" | "disabled";
  isAdmin: boolean;
  elevatedTaskRegistered: boolean;
  elevatedTaskPathMatches: boolean;
  disabledByWindowsTaskManager: boolean;
  supported: boolean;
  executablePath: string | null;
  registeredCommand: string | null;
  message: string;
}

let cachedIsElevated: boolean | null = null;

function getConfigPath(): string {
  try {
    return path.join(app.getPath("userData"), CONFIG_FILE_NAME);
  } catch {
    return path.join(process.cwd(), CONFIG_FILE_NAME);
  }
}

function readStartupConfig(): StartupConfig {
  try {
    const raw = fs.readFileSync(getConfigPath(), "utf8");
    const parsed = JSON.parse(raw) as StartupConfig;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeStartupConfig(patch: Partial<StartupConfig>) {
  try {
    const filePath = getConfigPath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const next = { ...readStartupConfig(), ...patch };
    fs.writeFileSync(filePath, JSON.stringify(next, null, 2), "utf8");
  } catch {
    // Never crash on config persistence error
  }
}

function normalizeWinPath(value: string | null | undefined): string {
  return (value ?? "").trim().replace(/^"+|"+$/g, "").toLowerCase();
}

export async function isProcessElevated(force = false): Promise<boolean> {
  if (process.platform !== "win32") return false;
  if (!force && cachedIsElevated !== null) return cachedIsElevated;

  try {
    await execFileAsync(FLTMC_EXE, [], { windowsHide: true, timeout: 3000 });
    cachedIsElevated = true;
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code !== "ENOENT") {
      cachedIsElevated = false;
      return false;
    }
  }

  try {
    await execFileAsync(NET_EXE, ["session"], {
      windowsHide: true,
      timeout: 3000,
    });
    cachedIsElevated = true;
    return true;
  } catch {
    cachedIsElevated = false;
    return false;
  }
}

export function resolveStartupExecutablePath(): string | null {
  // 1. Electron-builder Portable builds expose the real outer portable .exe here
  const portableFile = process.env.PORTABLE_EXECUTABLE_FILE?.trim();
  if (portableFile && fs.existsSync(portableFile)) {
    return portableFile;
  }

  // 2. Installed or unpacked packaged Electron executable
  if (app.isPackaged && fs.existsSync(process.execPath)) {
    return process.execPath;
  }

  // 3. Fallback when running in dev mode: prefer installed Omni Assistant first
  const localAppData = process.env.LOCALAPPDATA ?? "";
  const candidates = [
    path.join(localAppData, "Programs", "Omni Assistant", "Omni Assistant.exe"),
    path.join(localAppData, "Programs", "omni-assistant", "Omni Assistant.exe"),
    path.join(process.cwd(), "release", "win-unpacked", "Omni Assistant.exe"),
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // ignore
    }
  }

  return null;
}

async function queryRegValue(
  key: string,
  valueName: string,
): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(
      REG_EXE,
      ["query", key, "/v", valueName],
      { windowsHide: true, timeout: 4000 },
    );
    const lines = stdout.split(/\r?\n/).map((l) => l.trim());
    for (const line of lines) {
      if (line.toLowerCase().startsWith(valueName.toLowerCase())) {
        const match = line.match(/REG_\w+\s+(.+)$/i);
        if (match?.[1]) return match[1].trim();
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function isDisabledInStartupApproved(valueName: string): Promise<boolean> {
  const hex = await queryRegValue(APPROVED_KEY, valueName);
  if (!hex) return false;
  // Windows StartupApproved binary starts with 02 = enabled, 03/01/05 = disabled
  const firstByte = hex.slice(0, 2).toUpperCase();
  return firstByte !== "02" && firstByte !== "06";
}

async function clearStartupApprovedOverride(valueName: string) {
  try {
    await execFileAsync(
      REG_EXE,
      ["delete", APPROVED_KEY, "/v", valueName, "/f"],
      { windowsHide: true, timeout: 4000 },
    );
  } catch {
    // Key may not exist yet — safe to ignore
  }
}

async function removeRegistryRunEntries() {
  for (const name of [
    STARTUP_VALUE_NAME,
    "electron.app.Omni Assistant",
    "omni-assistant",
  ]) {
    try {
      await execFileAsync(REG_EXE, ["delete", RUN_KEY, "/v", name, "/f"], {
        windowsHide: true,
        timeout: 4000,
      });
    } catch {
      // ignore
    }
  }
}

async function queryElevatedStartupTask(): Promise<{
  exists: boolean;
  command: string | null;
  accessDenied: boolean;
}> {
  try {
    const { stdout } = await execFileAsync(
      SCHTASKS_EXE,
      ["/Query", "/TN", ELEVATED_TASK_NAME, "/XML"],
      { windowsHide: true, timeout: 5000 },
    );
    const cmdMatch = stdout.match(/<Command>([\s\S]*?)<\/Command>/i);
    const argMatch = stdout.match(/<Arguments>([\s\S]*?)<\/Arguments>/i);
    const cmd = cmdMatch?.[1]?.trim() ?? null;
    const args = argMatch?.[1]?.trim() ?? "";
    const fullCmd = cmd ? (args ? `"${cmd}" ${args}` : `"${cmd}"`) : null;
    return { exists: true, command: fullCmd, accessDenied: false };
  } catch (err) {
    const stderr = String(
      (err as { stderr?: string; message?: string })?.stderr ??
        (err as { message?: string })?.message ??
        "",
    );
    if (/access is denied|akses ditolak/i.test(stderr)) {
      return { exists: true, command: null, accessDenied: true };
    }
    return { exists: false, command: null, accessDenied: false };
  }
}

export function buildElevatedTaskRegistrationScript(
  executablePath: string,
): string {
  const escapedExe = executablePath.replace(/'/g, "''");
  const escapedTask = ELEVATED_TASK_NAME.replace(/'/g, "''");
  const escapedArgs = STARTUP_ARGS.join(" ").replace(/'/g, "''");

  return `
$ErrorActionPreference = 'Stop'
$exePath = '${escapedExe}'
$workDir = Split-Path -Parent $exePath
$userId = if ($env:USERDOMAIN) { "$env:USERDOMAIN\\$env:USERNAME" } else { $env:USERNAME }
$action = New-ScheduledTaskAction -Execute $exePath -Argument '${escapedArgs}' -WorkingDirectory $workDir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $userId
$principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName '${escapedTask}' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Omni Assistant Auto-Start (Administrator) untuk kontrol sistem & ASUS WMI otomatis saat Windows menyala.' -Force | Out-Null
'OK'
`.trim();
}

async function registerElevatedStartupTask(executablePath: string) {
  const script = buildElevatedTaskRegistrationScript(executablePath);
  const { stdout } = await execFileAsync(
    POWERSHELL_EXE,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
    { windowsHide: true, timeout: 12_000 },
  );

  if (!stdout.trim().endsWith("OK")) {
    throw new Error(
      "Windows Task Scheduler tidak mengonfirmasi pendaftaran Auto-Admin.",
    );
  }

  // Remove duplicate non-admin HKCU\Run entries so they never steal single-instance lock!
  await removeRegistryRunEntries();
  writeStartupConfig({
    userDisabledStartup: false,
    elevatedTaskInstalledForPath: executablePath,
    elevatedTaskRegisteredAt: new Date().toISOString(),
  });
}

async function deleteElevatedStartupTask(): Promise<boolean> {
  try {
    await execFileAsync(
      SCHTASKS_EXE,
      ["/Delete", "/TN", ELEVATED_TASK_NAME, "/F"],
      { windowsHide: true, timeout: 6000 },
    );
    writeStartupConfig({
      elevatedTaskInstalledForPath: null,
      elevatedTaskRegisteredAt: null,
    });
    return true;
  } catch (err) {
    const stderr = String(
      (err as { stderr?: string; message?: string })?.stderr ??
        (err as { message?: string })?.message ??
        "",
    );
    if (/cannot find the file|tidak dapat menemukan/i.test(stderr)) {
      writeStartupConfig({
        elevatedTaskInstalledForPath: null,
        elevatedTaskRegisteredAt: null,
      });
      return true;
    }
    return false;
  }
}

export async function getStartupAppStatus(): Promise<StartupAppStatus> {
  if (process.platform !== "win32") {
    return {
      enabled: false,
      mode: "disabled",
      isAdmin: false,
      elevatedTaskRegistered: false,
      elevatedTaskPathMatches: false,
      disabledByWindowsTaskManager: false,
      supported: false,
      executablePath: null,
      registeredCommand: null,
      message: "Startup Apps Windows hanya tersedia di Windows.",
    };
  }

  const [isAdmin, elevatedTask, registeredRegCommand] = await Promise.all([
    isProcessElevated(),
    queryElevatedStartupTask(),
    queryRegValue(RUN_KEY, STARTUP_VALUE_NAME),
  ]);

  const executablePath = resolveStartupExecutablePath();
  const config = readStartupConfig();
  const disabledByTaskMgr = registeredRegCommand
    ? await isDisabledInStartupApproved(STARTUP_VALUE_NAME)
    : false;

  // Determine elevated task target matching (also honor saved config if non-admin query was denied)
  const taskExists = elevatedTask.exists;
  const knownTaskTarget =
    elevatedTask.command ??
    (taskExists && config.elevatedTaskInstalledForPath
      ? `"${config.elevatedTaskInstalledForPath}" ${STARTUP_ARGS.join(" ")}`
      : null);

  let elevatedTaskPathMatches = false;
  if (taskExists && executablePath) {
    if (elevatedTask.command) {
      const cmdOnly = elevatedTask.command.replace(/\s+--startup\s*$/i, "");
      elevatedTaskPathMatches =
        normalizeWinPath(cmdOnly) === normalizeWinPath(executablePath);
    } else if (config.elevatedTaskInstalledForPath) {
      elevatedTaskPathMatches =
        normalizeWinPath(config.elevatedTaskInstalledForPath) ===
        normalizeWinPath(executablePath);
    } else {
      elevatedTaskPathMatches = true;
    }
  }

  const registryEnabled = Boolean(registeredRegCommand) && !disabledByTaskMgr;

  let mode: StartupAppStatus["mode"] = "disabled";
  let enabled = false;
  let registeredCommand: string | null = null;
  let message = "Belum terdaftar di Startup Windows.";

  if (taskExists) {
    mode = "elevated_task";
    enabled = true;
    registeredCommand = knownTaskTarget;
    if (isAdmin) {
      message = elevatedTaskPathMatches
        ? "Aktif (Auto-Admin Boot): Omni otomatis jalan sebagai Administrator saat Windows menyala — tidak perlu klik Run as Admin lagi."
        : "Jadwal Auto-Admin ditemukan untuk lokasi file lama; akan disinkronkan ke lokasi Omni terbaru.";
    } else {
      message =
        "Auto-Admin Boot sudah terdaftar! Saat Windows dinyalakan ulang, Omni otomatis berjalan sebagai Administrator tanpa pop-up UAC.";
    }
  } else if (registeredRegCommand && disabledByTaskMgr) {
    mode = "disabled";
    enabled = false;
    registeredCommand = registeredRegCommand;
    message =
      "Terdaftar di Startup Apps, tetapi sedang dinonaktifkan dari Task Manager / Windows Settings.";
  } else if (registryEnabled) {
    mode = "registry";
    enabled = true;
    registeredCommand = registeredRegCommand;
    message = isAdmin
      ? "Aktif di Startup Standar (HKCU). Aktifkan ulang toggle untuk upgrade ke Auto-Admin Boot."
      : "Aktif di Startup Standar (tanpa Admin). Tutup Omni lalu buka sekali dengan 'Run as administrator' agar otomatis menjadi Auto-Admin Boot.";
  } else if (!executablePath) {
    message =
      "Build .exe belum ditemukan. Jalankan installer atau `npm run dist:exe` terlebih dahulu.";
  } else if (!isAdmin) {
    message =
      "Belum aktif. Untuk Auto-Admin permanen saat boot, buka Omni sekali dengan 'Run as administrator'.";
  }

  return {
    enabled,
    mode,
    isAdmin,
    elevatedTaskRegistered: taskExists,
    elevatedTaskPathMatches,
    disabledByWindowsTaskManager: disabledByTaskMgr,
    supported: Boolean(executablePath),
    executablePath,
    registeredCommand,
    message,
  };
}

/**
 * Called automatically once at Omni startup:
 * When the user runs packaged Omni as Administrator ONCE (e.g. right after install/update),
 * automatically registers/refreshes the Windows Task Scheduler elevated logon task
 * (`OmniAssistantAutoStart`) and clears duplicate non-admin HKCU\Run entries so every
 * subsequent Windows boot launches Omni as Administrator automatically with ZERO UAC prompt!
 */
export async function ensureElevatedStartupOnAdminBoot(): Promise<{
  status: StartupAppStatus;
  justRegistered: boolean;
}> {
  const initial = await getStartupAppStatus();
  if (process.platform !== "win32" || !initial.isAdmin) {
    return { status: initial, justRegistered: false };
  }

  const config = readStartupConfig();
  if (config.userDisabledStartup) {
    return { status: initial, justRegistered: false };
  }

  // Only auto-register when running packaged app (installed or portable .exe)
  if (!app.isPackaged || !initial.executablePath) {
    return { status: initial, justRegistered: false };
  }

  const duplicateRegExists = Boolean(
    await queryRegValue(RUN_KEY, STARTUP_VALUE_NAME),
  );
  const needsRegistration =
    !initial.elevatedTaskRegistered ||
    !initial.elevatedTaskPathMatches ||
    duplicateRegExists;

  if (!needsRegistration) {
    return { status: initial, justRegistered: false };
  }

  try {
    await registerElevatedStartupTask(initial.executablePath);
    const updated = await getStartupAppStatus();
    return {
      status: updated,
      justRegistered: !initial.elevatedTaskRegistered,
    };
  } catch (error) {
    console.warn("[omni-startup] gagal auto-register Auto-Admin task:", error);
    return { status: initial, justRegistered: false };
  }
}

export async function setStartupAppEnabled(
  enabled: boolean,
): Promise<StartupAppStatus> {
  if (process.platform !== "win32") {
    return getStartupAppStatus();
  }

  const isAdmin = await isProcessElevated();
  const executablePath = resolveStartupExecutablePath();

  if (enabled) {
    if (!executablePath) {
      throw new Error(
        "File Omni Assistant.exe tidak ditemukan. Jalankan installer atau build .exe terlebih dahulu.",
      );
    }

    writeStartupConfig({ userDisabledStartup: false });

    if (isAdmin) {
      // Elevated path: use official Windows Task Scheduler RunLevel=Highest (zero duplicate HKCU\Run)
      await registerElevatedStartupTask(executablePath);
      return getStartupAppStatus();
    }

    // Standard user path: if Auto-Admin task is already registered, keep it and don't add duplicate Run entry!
    const existingTask = await queryElevatedStartupTask();
    if (existingTask.exists) {
      await removeRegistryRunEntries();
      return getStartupAppStatus();
    }

    // Fallback to standard HKCU\Run until user runs Omni as Administrator once
    const command = `"${executablePath}" ${STARTUP_ARGS.join(" ")}`;
    await execFileAsync(
      REG_EXE,
      [
        "add",
        RUN_KEY,
        "/v",
        STARTUP_VALUE_NAME,
        "/t",
        "REG_SZ",
        "/d",
        command,
        "/f",
      ],
      { windowsHide: true, timeout: 5000 },
    );
    await clearStartupApprovedOverride(STARTUP_VALUE_NAME);
    // Clean legacy entries only
    for (const legacy of ["electron.app.Omni Assistant", "omni-assistant"]) {
      try {
        await execFileAsync(REG_EXE, ["delete", RUN_KEY, "/v", legacy, "/f"], {
          windowsHide: true,
          timeout: 4000,
        });
      } catch {
        // ignore
      }
    }
    return getStartupAppStatus();
  }

  // Disabling startup
  writeStartupConfig({ userDisabledStartup: true });
  await removeRegistryRunEntries();

  const existingTask = await queryElevatedStartupTask();
  if (existingTask.exists) {
    if (isAdmin) {
      await deleteElevatedStartupTask();
    } else {
      const status = await getStartupAppStatus();
      return {
        ...status,
        message:
          "Startup Registry dimatikan, tetapi jadwal Auto-Admin di Task Scheduler butuh izin Administrator untuk dihapus. Buka Omni sekali sebagai Administrator lalu matikan toggle ini.",
      };
    }
  }

  return getStartupAppStatus();
}

export async function openWindowsStartupSettings() {
  await shell.openExternal("ms-settings:startupapps");
}

export function getElevatedStartupTaskName(): string {
  return ELEVATED_TASK_NAME;
}
