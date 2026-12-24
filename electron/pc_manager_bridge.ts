import { shell } from "electron";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { getUserDataPath, readJsonFile, writeJsonFile } from "./config";
import { addDecision } from "./memory_manager";
import { showNotification } from "./notification_service";
import { markActionResult } from "./safety_guard";
import { freeUpMemory } from "./systemControl";

const execFileAsync = promisify(execFile);
const POWERSHELL = path.join(
  process.env.WINDIR ?? "C:\\Windows",
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);

const PC_MANAGER_APP_ID = "Microsoft.MicrosoftPCManager_8wekyb3d8bbwe!App";

const PROTECTED_SYSTEM_PROCESSES = new Set([
  "system",
  "idle",
  "registry",
  "smss",
  "csrss",
  "wininit",
  "winlogon",
  "services",
  "lsass",
  "svchost",
  "dwm",
  "fontdrvhost",
  "sihost",
  "explorer",
  "taskhostw",
  "shellexperiencehost",
  "startmenuexperiencehost",
  "searchhost",
  "msmpeng",
  "securityhealthservice",
  "memory compression",
  "omni assistant",
  "electron",
]);

export interface TaskManagerProcess {
  pid: number;
  name: string;
  memoryMb: number;
  cpuSeconds: number;
  priority: string;
  windowTitle: string;
  protected: boolean;
}

export interface StartupAppEntry {
  name: string;
  command: string;
  location: "HKCU" | "HKLM" | "StartupFolder";
  canDisableSafely: boolean;
}

export interface InstalledAppEntry {
  name: string;
  publisher: string;
  version: string;
  sizeMb: number | null;
  uninstallString: string;
  source: "HKLM" | "HKCU" | "Store";
}

export interface PcManagerStatus {
  installed: boolean;
  serviceRunning: boolean;
  appOpen: boolean;
  packageFamilyName: string | null;
}

export interface TaskManagerSnapshot {
  pcManager: PcManagerStatus;
  topProcesses: TaskManagerProcess[];
  startupApps: StartupAppEntry[];
  tempJunkMb: number;
  tempJunkFiles: number;
  systemDriveFreeGb: number | null;
  systemDriveTotalGb: number | null;
  sampledAt: string;
}

export type ApprovalActionType =
  | "end_process"
  | "set_process_priority"
  | "clean_temp_files"
  | "disable_startup_app"
  | "uninstall_app";

export interface PendingApproval {
  id: string;
  actionType: ApprovalActionType;
  title: string;
  target: string;
  reason: string;
  risk: "low" | "medium" | "high";
  viaPcManager?: boolean;
  payload: Record<string, unknown>;
  status: "pending" | "approved" | "rejected" | "failed" | "expired";
  resultMessage?: string;
  createdAt: string;
  expiresAt?: string;
  resolvedAt?: string;
}

const APPROVAL_TTL_MS = 5 * 60 * 1000;
const DEFAULT_TEMP_MIN_AGE_MS = 24 * 60 * 60 * 1000;

type ApprovalListener = (approvals: PendingApproval[]) => void;

const approvals: PendingApproval[] = [];
const approvalListeners = new Set<ApprovalListener>();

let cachedSnapshot: TaskManagerSnapshot | null = null;
let lastSnapshotAt = 0;
let pendingSnapshotTask: Promise<TaskManagerSnapshot> | null = null;
const SNAPSHOT_TTL_MS = 10_000;

async function runPowerShell(script: string, timeoutMs = 14_000) {
  const { stdout } = await execFileAsync(
    POWERSHELL,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
    {
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  return stdout.trim();
}

function normalizeProc(name: string) {
  return name.trim().toLowerCase().replace(/\.exe$/i, "");
}

function notifyApprovalListeners() {
  const list = listPendingApprovals();
  for (const listener of approvalListeners) {
    try {
      listener(list);
    } catch {}
  }
}

export function onApprovalsChanged(listener: ApprovalListener) {
  approvalListeners.add(listener);
  return () => {
    approvalListeners.delete(listener);
  };
}

export function listPendingApprovals(): PendingApproval[] {
  return approvals.slice(0, 20).map((item) => ({ ...item }));
}

function scanUserTempSummary(): { totalMb: number; fileCount: number } {
  const tempDir = os.tmpdir();
  let totalBytes = 0;
  let fileCount = 0;

  try {
    const entries = fs.readdirSync(tempDir, { withFileTypes: true });
    for (const entry of entries.slice(0, 800)) {
      const fullPath = path.join(tempDir, entry.name);
      try {
        if (entry.isFile()) {
          const st = fs.statSync(fullPath);
          totalBytes += st.size;
          fileCount += 1;
        } else if (entry.isDirectory()) {
          const sub = fs.readdirSync(fullPath, { withFileTypes: true });
          for (const subEntry of sub.slice(0, 80)) {
            if (!subEntry.isFile()) continue;
            try {
              const st = fs.statSync(path.join(fullPath, subEntry.name));
              totalBytes += st.size;
              fileCount += 1;
            } catch {}
          }
        }
      } catch {}
    }
  } catch {}

  return {
    totalMb: Math.round((totalBytes / (1024 * 1024)) * 10) / 10,
    fileCount,
  };
}

export async function getTaskManagerSnapshot(
  force = false,
): Promise<TaskManagerSnapshot> {
  const now = Date.now();
  if (!force && cachedSnapshot && now - lastSnapshotAt < SNAPSHOT_TTL_MS) {
    return cachedSnapshot;
  }
  if (pendingSnapshotTask) return pendingSnapshotTask;

  pendingSnapshotTask = (async () => {
    try {
      const tempInfo = scanUserTempSummary();
      const output = await runPowerShell(`
        $ErrorActionPreference = 'SilentlyContinue'
        $procs = Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 15 | ForEach-Object {
          $prio = 'Normal'
          try { $prio = $_.PriorityClass.ToString() } catch {}
          [pscustomobject]@{
            pid = $_.Id
            name = $_.ProcessName
            memoryMb = [math]::Round($_.WorkingSet64 / 1MB)
            cpuSeconds = if ($null -ne $_.CPU) { [math]::Round($_.CPU, 1) } else { 0 }
            priority = $prio
            windowTitle = if ($_.MainWindowTitle) { $_.MainWindowTitle.Substring(0, [math]::Min(60, $_.MainWindowTitle.Length)) } else { '' }
          }
        }

        $startup = @()
        $hkcuRun = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
        if ($hkcuRun) {
          $hkcuRun.PSObject.Properties | Where-Object { $_.Name -notmatch '^PS' } | ForEach-Object {
            $startup += [pscustomobject]@{ name = $_.Name; command = [string]$_.Value; location = 'HKCU' }
          }
        }
        $hklmRun = Get-ItemProperty 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
        if ($hklmRun) {
          $hklmRun.PSObject.Properties | Where-Object { $_.Name -notmatch '^PS' } | ForEach-Object {
            $startup += [pscustomobject]@{ name = $_.Name; command = [string]$_.Value; location = 'HKLM' }
          }
        }

        $pcmPkg = Get-AppxPackage *PCManager* | Select-Object -First 1
        $pcmSvc = Get-Service *PCManager*,*MSPC* | Where-Object { $_.Status -eq 'Running' } | Select-Object -First 1
        $pcmProc = Get-Process *MSPCManager*,*PCManager* | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1

        $drive = Get-PSDrive -Name C
        $freeGb = if ($drive) { [math]::Round($drive.Free / 1GB, 1) } else { $null }
        $totalGb = if ($drive) { [math]::Round(($drive.Used + $drive.Free) / 1GB, 1) } else { $null }

        [pscustomobject]@{
          topProcesses = @($procs)
          startupApps = @($startup | Select-Object -First 20)
          pcManager = [pscustomobject]@{
            installed = [bool]$pcmPkg
            serviceRunning = [bool]$pcmSvc
            appOpen = [bool]$pcmProc
            packageFamilyName = if ($pcmPkg) { $pcmPkg.PackageFamilyName } else { $null }
          }
          systemDriveFreeGb = $freeGb
          systemDriveTotalGb = $totalGb
        } | ConvertTo-Json -Depth 5 -Compress
      `);

      const parsed = JSON.parse(output) as {
        topProcesses?: Array<{
          pid: number;
          name: string;
          memoryMb: number;
          cpuSeconds: number;
          priority: string;
          windowTitle: string;
        }>;
        startupApps?: Array<{
          name: string;
          command: string;
          location: "HKCU" | "HKLM";
        }>;
        pcManager?: PcManagerStatus;
        systemDriveFreeGb?: number | null;
        systemDriveTotalGb?: number | null;
      };

      const snapshot: TaskManagerSnapshot = {
        pcManager: parsed.pcManager ?? {
          installed: false,
          serviceRunning: false,
          appOpen: false,
          packageFamilyName: null,
        },
        topProcesses: (parsed.topProcesses ?? []).map((p) => ({
          ...p,
          protected: PROTECTED_SYSTEM_PROCESSES.has(normalizeProc(p.name)),
        })),
        startupApps: (parsed.startupApps ?? []).map((s) => ({
          ...s,
          canDisableSafely: s.location === "HKCU",
        })),
        tempJunkMb: tempInfo.totalMb,
        tempJunkFiles: tempInfo.fileCount,
        systemDriveFreeGb: parsed.systemDriveFreeGb ?? null,
        systemDriveTotalGb: parsed.systemDriveTotalGb ?? null,
        sampledAt: new Date().toISOString(),
      };

      cachedSnapshot = snapshot;
      lastSnapshotAt = Date.now();
      return snapshot;
    } catch {
      const tempInfo = scanUserTempSummary();
      return (
        cachedSnapshot ?? {
          pcManager: {
            installed: false,
            serviceRunning: false,
            appOpen: false,
            packageFamilyName: null,
          },
          topProcesses: [],
          startupApps: [],
          tempJunkMb: tempInfo.totalMb,
          tempJunkFiles: tempInfo.fileCount,
          systemDriveFreeGb: null,
          systemDriveTotalGb: null,
          sampledAt: new Date().toISOString(),
        }
      );
    } finally {
      pendingSnapshotTask = null;
    }
  })();

  return pendingSnapshotTask;
}

export async function listInstalledApps(
  query?: string,
): Promise<InstalledAppEntry[]> {
  try {
    const safeQuery = (query ?? "").trim().toLowerCase();
    const output = await runPowerShell(`
      $ErrorActionPreference = 'SilentlyContinue'
      $paths = @(
        @{ p = 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'; s = 'HKLM' },
        @{ p = 'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'; s = 'HKLM' },
        @{ p = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'; s = 'HKCU' }
      )
      $apps = foreach ($item in $paths) {
        Get-ItemProperty $item.p | Where-Object { $_.DisplayName -and -not $_.SystemComponent } | ForEach-Object {
          [pscustomobject]@{
            name = [string]$_.DisplayName
            publisher = [string]$_.Publisher
            version = [string]$_.DisplayVersion
            sizeMb = if ($_.EstimatedSize) { [math]::Round($_.EstimatedSize / 1024, 1) } else { $null }
            uninstallString = [string]$_.UninstallString
            source = $item.s
          }
        }
      }
      @($apps | Sort-Object name -Unique) | ConvertTo-Json -Depth 4 -Compress
    `, 16_000);

    if (!output) return [];
    const raw = JSON.parse(output) as InstalledAppEntry | InstalledAppEntry[];
    const list = Array.isArray(raw) ? raw : [raw];
    const filtered = safeQuery
      ? list.filter(
          (a) =>
            a.name.toLowerCase().includes(safeQuery) ||
            a.publisher.toLowerCase().includes(safeQuery),
        )
      : list;
    return filtered.slice(0, 60);
  } catch {
    return [];
  }
}

export async function openMicrosoftPcManager() {
  await shell.openExternal(`shell:AppsFolder\\${PC_MANAGER_APP_ID}`);
  return "Microsoft PC Manager dibuka.";
}

export async function openWindowsTaskManager() {
  await shell.openPath(
    path.join(process.env.WINDIR ?? "C:\\Windows", "System32", "Taskmgr.exe"),
  );
  return "Windows Task Manager dibuka.";
}

export async function runSafePcBoost(openPcManagerUi = false) {
  const mem = await freeUpMemory();
  if (openPcManagerUi) {
    try {
      await openMicrosoftPcManager();
    } catch {}
  }
  return openPcManagerUi
    ? `${mem.message} Microsoft PC Manager juga dibuka untuk Boost/Deep Cleanup lanjutan.`
    : mem.message;
}

/**
 * Enqueue a permission-gated action. NEVER executes automatically —
 * requires explicit user approval via approvePendingAction(id)!
 */
export function requestUserApproval(input: {
  actionType: ApprovalActionType;
  title: string;
  target: string;
  reason: string;
  risk: "low" | "medium" | "high";
  viaPcManager?: boolean;
  payload: Record<string, unknown>;
}): PendingApproval {
  // Block critical Windows system processes immediately
  if (
    input.actionType === "end_process" ||
    input.actionType === "set_process_priority"
  ) {
    const procName = normalizeProc(String(input.payload.processName ?? input.target));
    if (PROTECTED_SYSTEM_PROCESSES.has(procName)) {
      const blocked: PendingApproval = {
        id: `apr-${Date.now().toString(36)}`,
        ...input,
        status: "rejected",
        resultMessage: `Proses sistem penting "${input.target}" dilindungi dan tidak boleh diubah/ditutup.`,
        createdAt: new Date().toISOString(),
        resolvedAt: new Date().toISOString(),
      };
      markActionResult(`approval:${input.actionType}`, "failed", blocked.resultMessage!);
      return blocked;
    }
  }

  const now = Date.now();
  const payloadCopy: Record<string, unknown> = { ...input.payload };
  if (
    (input.actionType === "end_process" ||
      input.actionType === "set_process_priority") &&
    !payloadCopy.boundProcessName
  ) {
    payloadCopy.boundProcessName = normalizeProc(
      String(input.payload.processName ?? input.target),
    );
  }

  const item: PendingApproval = {
    id: `apr-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    actionType: input.actionType,
    title: input.title,
    target: input.target,
    reason: input.reason,
    risk: input.risk,
    viaPcManager: input.viaPcManager,
    payload: payloadCopy,
    status: "pending",
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + APPROVAL_TTL_MS).toISOString(),
  };

  approvals.unshift(item);
  if (approvals.length > 30) approvals.length = 30;
  notifyApprovalListeners();
  showNotification(
    "Omni Membutuhkan Izin Anda",
    `${item.title} (${item.target}) — Buka Omni untuk Izinkan atau Tolak.`,
  );
  return { ...item };
}

function cleanUserTempDirectory(options?: {
  minAgeMs?: number;
  dryRun?: boolean;
}): {
  removedFiles: number;
  freedMb: number;
  skippedRecent: number;
  dryRun: boolean;
} {
  const tempDir = os.tmpdir();
  const minAgeMs = options?.minAgeMs ?? DEFAULT_TEMP_MIN_AGE_MS;
  const dryRun = Boolean(options?.dryRun);
  const now = Date.now();
  let removedFiles = 0;
  let freedBytes = 0;
  let skippedRecent = 0;

  const entries = fs.readdirSync(tempDir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(tempDir, entry.name);
    try {
      const lstat = fs.lstatSync(fullPath);
      if (lstat.isSymbolicLink()) continue;

      if (lstat.isFile()) {
        if (now - lstat.mtimeMs < minAgeMs) {
          skippedRecent += 1;
          continue;
        }
        if (!dryRun) {
          fs.unlinkSync(fullPath);
        }
        removedFiles += 1;
        freedBytes += lstat.size;
      } else if (lstat.isDirectory()) {
        const subFiles = fs.readdirSync(fullPath, { withFileTypes: true });
        for (const sub of subFiles) {
          const subPath = path.join(fullPath, sub.name);
          try {
            const subStat = fs.lstatSync(subPath);
            if (subStat.isSymbolicLink() || !subStat.isFile()) continue;
            if (now - subStat.mtimeMs < minAgeMs) {
              skippedRecent += 1;
              continue;
            }
            if (!dryRun) {
              fs.unlinkSync(subPath);
            }
            removedFiles += 1;
            freedBytes += subStat.size;
          } catch {}
        }
        if (!dryRun && now - lstat.mtimeMs >= minAgeMs) {
          try {
            if (fs.readdirSync(fullPath).length === 0) {
              fs.rmdirSync(fullPath);
            }
          } catch {}
        }
      }
    } catch {
      // Locked files in use by Windows/apps are safely skipped
    }
  }

  return {
    removedFiles,
    freedMb: Math.round((freedBytes / (1024 * 1024)) * 10) / 10,
    skippedRecent,
    dryRun,
  };
}

function getStartupBackupFile() {
  return getUserDataPath("disabled-startup-backup.json");
}

async function disableHkcuStartupApp(appName: string) {
  const safeName = appName.replace(/'/g, "''");
  const currentCmd = await runPowerShell(`
    $item = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -Name '${safeName}' -ErrorAction Stop
    [string]$item.'${safeName}'
  `);

  const backups = readJsonFile<Record<string, string>>(getStartupBackupFile(), {});
  backups[appName] = currentCmd;
  writeJsonFile(getStartupBackupFile(), backups);

  await runPowerShell(`
    Remove-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -Name '${safeName}' -ErrorAction Stop
    'ok'
  `);

  return `Startup "${appName}" dinonaktifkan (backup tersimpan di userData agar bisa dikembalikan).`;
}

async function verifyLivePidIdentity(
  pid: number,
  expectedNormName: string,
): Promise<{ actualName: string }> {
  const out = await runPowerShell(
    `$p = Get-Process -Id ${pid} -ErrorAction Stop; [pscustomobject]@{ name = [string]$p.ProcessName } | ConvertTo-Json -Compress`,
  );
  const parsed = JSON.parse(out) as { name?: string };
  const actualName = String(parsed.name ?? "").trim();
  const actualNorm = normalizeProc(actualName);
  if (!actualNorm) {
    throw new Error(`PID ${pid} tidak ditemukan saat verifikasi ulang.`);
  }
  if (PROTECTED_SYSTEM_PROCESSES.has(actualNorm)) {
    throw new Error(
      `PID ${pid} merujuk ke proses sistem dilindungi "${actualName}"; eksekusi dibatalkan.`,
    );
  }
  if (expectedNormName && actualNorm !== expectedNormName) {
    throw new Error(
      `Identitas PID ${pid} berubah (disetujui: "${expectedNormName}", aktual: "${actualName}"); eksekusi dibatalkan demi keamanan.`,
    );
  }
  return { actualName };
}

async function executeApprovedAction(item: PendingApproval): Promise<string> {
  switch (item.actionType) {
    case "end_process": {
      const pid = Number(item.payload.pid);
      const name = String(
        item.payload.boundProcessName ?? item.payload.processName ?? item.target,
      ).trim();
      const norm = normalizeProc(name);
      if (PROTECTED_SYSTEM_PROCESSES.has(norm)) {
        throw new Error(`Proses sistem "${name}" dilindungi.`);
      }
      if (Number.isInteger(pid) && pid > 4) {
        const verified = await verifyLivePidIdentity(pid, norm);
        await runPowerShell(`Stop-Process -Id ${pid} -ErrorAction Stop; 'ok'`);
        return `Proses "${verified.actualName}" (PID ${pid}, terverifikasi) berhasil ditutup atas izin Anda.`;
      }
      const safeName = norm.replace(/'/g, "''");
      await runPowerShell(
        `Get-Process -Name '${safeName}' -ErrorAction Stop | Stop-Process -ErrorAction Stop; 'ok'`,
      );
      return `Proses "${name}" berhasil ditutup atas izin Anda.`;
    }

    case "set_process_priority": {
      const pid = Number(item.payload.pid);
      const name = String(
        item.payload.boundProcessName ?? item.payload.processName ?? item.target,
      ).trim();
      const norm = normalizeProc(name);
      if (PROTECTED_SYSTEM_PROCESSES.has(norm)) {
        throw new Error(`Proses sistem "${name}" dilindungi.`);
      }
      const rawPrio = String(item.payload.priority ?? "BelowNormal");
      const allowed = ["Idle", "BelowNormal", "Normal", "AboveNormal", "High"];
      const prio = allowed.includes(rawPrio) ? rawPrio : "BelowNormal";
      const safeName = norm.replace(/'/g, "''");

      if (Number.isInteger(pid) && pid > 4) {
        await verifyLivePidIdentity(pid, norm);
        await runPowerShell(
          `$p = Get-Process -Id ${pid} -ErrorAction Stop; $p.PriorityClass = '${prio}'; 'ok'`,
        );
      } else {
        await runPowerShell(
          `Get-Process -Name '${safeName}' -ErrorAction Stop | ForEach-Object { $_.PriorityClass = '${prio}' }; 'ok'`,
        );
      }
      return `Prioritas proses "${name}" diubah ke ${prio} atas izin Anda.`;
    }

    case "clean_temp_files": {
      const dryRun = Boolean(item.payload.dryRun);
      const cleaned = cleanUserTempDirectory({ dryRun });
      if (dryRun) {
        return `[Dry-Run] Kandidat file temp >24 jam: ${cleaned.removedFiles} file (${cleaned.freedMb} MB; ${cleaned.skippedRecent} file baru dilewati).`;
      }
      if (item.viaPcManager) {
        try {
          await openMicrosoftPcManager();
        } catch {}
      }
      return item.viaPcManager
        ? `Berhasil menghapus ${cleaned.removedFiles} file temp >24 jam (${cleaned.freedMb} MB; ${cleaned.skippedRecent} file baru dilewati) & membuka Microsoft PC Manager.`
        : `Berhasil menghapus ${cleaned.removedFiles} file temp >24 jam (${cleaned.freedMb} MB; ${cleaned.skippedRecent} file baru dilewati) atas izin Anda.`;
    }

    case "disable_startup_app": {
      const appName = String(item.payload.appName ?? item.target).trim();
      return await disableHkcuStartupApp(appName);
    }

    case "uninstall_app": {
      const appName = String(item.payload.appName ?? item.target).trim();
      const usePcManager = item.viaPcManager !== false;
      if (usePcManager) {
        // Cooperate safely with Microsoft PC Manager App Management UI!
        try {
          await openMicrosoftPcManager();
          return `Izin diberikan. Microsoft PC Manager dibuka — silakan buka menu "Apps > App management" lalu klik Uninstall pada "${appName}" (atau gunakan Windows Settings Apps yang juga tersedia).`;
        } catch {
          await shell.openExternal("ms-settings:appsfeatures");
          return `Izin diberikan. Halaman Windows Installed Apps dibuka untuk meng-uninstall "${appName}".`;
        }
      } else {
        await shell.openExternal("ms-settings:appsfeatures");
        return `Izin diberikan. Halaman Windows Installed Apps dibuka agar Anda bisa meng-uninstall "${appName}" dengan aman.`;
      }
    }
  }
}

export async function approvePendingAction(
  approvalId: string,
): Promise<PendingApproval | null> {
  const target = approvals.find((item) => item.id === approvalId);
  if (!target || target.status !== "pending") return target ? { ...target } : null;

  if (target.expiresAt && Date.now() > Date.parse(target.expiresAt)) {
    target.status = "expired";
    target.resultMessage =
      "Permintaan izin telah kedaluwarsa (>5 menit). Buat permintaan baru jika masih diperlukan.";
    target.resolvedAt = new Date().toISOString();
    markActionResult(`expired:${target.actionType}`, "failed", target.resultMessage);
    notifyApprovalListeners();
    return { ...target };
  }

  try {
    const msg = await executeApprovedAction(target);
    target.status = "approved";
    target.resultMessage = msg;
    target.resolvedAt = new Date().toISOString();
    cachedSnapshot = null; // Invalidate cache so UI refreshes cleanly
    markActionResult(`approved:${target.actionType}`, "success", msg);
    addDecision(`User mengizinkan ${target.title}: ${msg}`);
    showNotification("Omni Assistant", `✅ ${msg}`);
  } catch (error) {
    const errMsg =
      error instanceof Error ? error.message : "Aksi gagal dijalankan.";
    target.status = "failed";
    target.resultMessage = `Gagal: ${errMsg}`;
    target.resolvedAt = new Date().toISOString();
    markActionResult(`approved:${target.actionType}`, "failed", errMsg);
  }

  notifyApprovalListeners();
  return { ...target };
}

export function rejectPendingAction(
  approvalId: string,
): PendingApproval | null {
  const target = approvals.find((item) => item.id === approvalId);
  if (!target || target.status !== "pending") return target ? { ...target } : null;

  target.status = "rejected";
  target.resultMessage = "Ditolak oleh pengguna. Tidak ada perubahan dilakukan.";
  target.resolvedAt = new Date().toISOString();
  markActionResult(
    `rejected:${target.actionType}`,
    "failed",
    `User menolak: ${target.title}`,
  );
  addDecision(`User menolak aksi: ${target.title}`);
  notifyApprovalListeners();
  return { ...target };
}
