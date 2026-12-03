import { app, shell } from "electron";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const REG_EXE = path.join(
  process.env.WINDIR ?? "C:\\Windows",
  "System32",
  "reg.exe",
);
const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const APPROVED_KEY =
  "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run";
const STARTUP_VALUE_NAME = "Omni Assistant";
const STARTUP_ARGS = ["--startup"];

export interface StartupAppStatus {
  enabled: boolean;
  disabledByWindowsTaskManager: boolean;
  supported: boolean;
  executablePath: string | null;
  registeredCommand: string | null;
  message: string;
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

  // 3. Fallback when running in dev mode: locate installed or built release .exe
  const localAppData = process.env.LOCALAPPDATA ?? "";
  const candidates = [
    path.join(localAppData, "Programs", "omni-assistant", "Omni Assistant.exe"),
    path.join(localAppData, "Programs", "Omni Assistant", "Omni Assistant.exe"),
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

async function queryRegValue(key: string, valueName: string): Promise<string | null> {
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

async function removeLegacyRunEntries() {
  for (const legacy of ["electron.app.Omni Assistant", "omni-assistant"]) {
    try {
      await execFileAsync(
        REG_EXE,
        ["delete", RUN_KEY, "/v", legacy, "/f"],
        { windowsHide: true, timeout: 4000 },
      );
    } catch {
      // ignore
    }
  }
}

export async function getStartupAppStatus(): Promise<StartupAppStatus> {
  if (process.platform !== "win32") {
    return {
      enabled: false,
      disabledByWindowsTaskManager: false,
      supported: false,
      executablePath: null,
      registeredCommand: null,
      message: "Startup Apps Windows hanya tersedia di Windows.",
    };
  }

  const executablePath = resolveStartupExecutablePath();
  const registeredCommand = await queryRegValue(RUN_KEY, STARTUP_VALUE_NAME);
  const disabledByTaskMgr = registeredCommand
    ? await isDisabledInStartupApproved(STARTUP_VALUE_NAME)
    : false;

  const enabled = Boolean(registeredCommand) && !disabledByTaskMgr;

  let message = "Belum terdaftar di Windows Startup Apps.";
  if (registeredCommand && disabledByTaskMgr) {
    message =
      "Terdaftar di Startup Apps, tetapi sedang dinonaktifkan dari Task Manager / Windows Settings.";
  } else if (enabled) {
    message = "Aktif di Windows Startup Apps (otomatis jalan saat login Windows).";
  } else if (!executablePath) {
    message =
      "Build .exe belum ditemukan. Jalankan `npm run dist:exe` terlebih dahulu.";
  }

  return {
    enabled,
    disabledByWindowsTaskManager: disabledByTaskMgr,
    supported: Boolean(executablePath),
    executablePath,
    registeredCommand,
    message,
  };
}

export async function setStartupAppEnabled(
  enabled: boolean,
): Promise<StartupAppStatus> {
  if (process.platform !== "win32") {
    return getStartupAppStatus();
  }

  const executablePath = resolveStartupExecutablePath();
  if (enabled) {
    if (!executablePath) {
      throw new Error(
        "File Omni Assistant.exe tidak ditemukan. Jalankan installer atau build .exe terlebih dahulu.",
      );
    }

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
    await removeLegacyRunEntries();
  } else {
    try {
      await execFileAsync(
        REG_EXE,
        ["delete", RUN_KEY, "/v", STARTUP_VALUE_NAME, "/f"],
        { windowsHide: true, timeout: 5000 },
      );
    } catch {
      // Already absent
    }
    await removeLegacyRunEntries();
  }

  return getStartupAppStatus();
}

export async function openWindowsStartupSettings() {
  await shell.openExternal("ms-settings:startupapps");
}
