import { getUserDataPath, readJsonFile, writeJsonFile } from "./config";
import {
  getSafetySettings,
  markActionResult,
  type AutomationRisk,
} from "./safety_guard";
import type { BatteryMode, FanMode } from "./systemControl";
import type { MaintenanceItemId } from "./laptop_care";

export type ActionRiskLevel = "read-only" | AutomationRisk;

export type ActionSource =
  | "user_panel"
  | "chat"
  | "scheduler"
  | "workflow"
  | "dashboard_profile"
  | "ipc"
  | "local_api";

export interface ActionAuditRecord {
  action: string;
  source: ActionSource;
  risk: ActionRiskLevel;
  status: "allowed" | "blocked" | "dry-run" | "success" | "failed";
  reason: string;
  createdAt: string;
}

export interface ActionExecutionResult<T = unknown> {
  status: "success" | "dry-run" | "blocked" | "failed";
  ok: boolean;
  message: string;
  data?: T;
}

const AUDIT_FILE = "action-audit.json";
const cooldownMap = new Map<string, number>();

const RISK_REGISTRY: Record<string, ActionRiskLevel> = {
  // Read-only
  get_system_status: "read-only",
  get_laptop_health: "read-only",
  inspect_task_manager: "read-only",
  list_installed_apps: "read-only",
  list_scheduled_tasks: "read-only",
  read_clipboard: "read-only",
  list_memory_notes: "read-only",
  analyze_screen: "read-only",

  // Low risk
  notify: "low",
  showNotification: "low",
  pauseBackgroundCleanup: "low",
  save_memory_note: "low",
  open_ghelper: "low",
  open_myasus: "low",
  open_pc_manager: "low",
  open_task_manager: "low",
  open_ai_studio_camera: "low",
  sync_ghelper: "low",
  create_scheduled_task: "low",
  delete_scheduled_task: "low",
  record_maintenance_done: "low",

  // Medium risk (hardware & system state mutations)
  set_fan_mode: "medium",
  setFanPerformance: "medium",
  setFanStandard: "medium",
  set_battery_mode: "medium",
  setBatteryBalanced: "medium",
  setBatteryLifespan: "medium",
  set_display_refresh_rate: "medium",
  set_samsung_mode: "medium",
  setSSDPerformance: "medium",
  setSSDBalanced: "medium",
  setSSDPowerSaving: "medium",
  free_memory_safe: "medium",
  freeMemorySafe: "medium",
  set_profile: "medium",
  restore_auto_control: "medium",
  set_process_priority: "medium",

  // High risk (destructive / persistent OS mutations)
  end_process: "high",
  clean_temp_files: "high",
  disable_startup_app: "high",
  uninstall_app: "high",
  set_windows_startup: "high",
  killSystemProcess: "high",
  formatDisk: "high",
  restartWindows: "high",
  deleteFiles: "high",
};

export function classifyActionRisk(action: string): ActionRiskLevel {
  return RISK_REGISTRY[action] ?? "medium";
}

function appendAudit(record: ActionAuditRecord) {
  try {
    const file = getUserDataPath(AUDIT_FILE);
    const existing = readJsonFile<ActionAuditRecord[]>(file, []);
    const next = [...(Array.isArray(existing) ? existing : []), record].slice(-300);
    writeJsonFile(file, next);
  } catch {
    // Audit persistence should never crash caller
  }
}

/* ============================================================================
 * Strict Parameter Validators (Never Silently Fallback Invalid Hardware Args)
 * ============================================================================ */

export function validateFanMode(raw: unknown): { ok: true; value: FanMode } | { ok: false; error: string } {
  const s = String(raw ?? "").trim().toLowerCase();
  if (s === "performance" || s === "turbo") return { ok: true, value: "performance" };
  if (s === "standard" || s === "balanced" || s === "normal") return { ok: true, value: "standard" };
  return {
    ok: false,
    error: `Mode kipas "${s}" tidak valid. Gunakan "standard" atau "performance".`,
  };
}

export function validateBatteryMode(raw: unknown): { ok: true; value: BatteryMode } | { ok: false; error: string } {
  const s = String(raw ?? "").trim().toLowerCase();
  if (s === "full" || s === "100") return { ok: true, value: "full" };
  if (s === "balanced" || s === "80") return { ok: true, value: "balanced" };
  if (s === "lifespan" || s === "60") return { ok: true, value: "lifespan" };
  return {
    ok: false,
    error: `Mode baterai "${s}" tidak valid. Gunakan "full", "balanced", atau "lifespan".`,
  };
}

export function validateDurationMinutes(
  raw: unknown,
  defaultMins: number,
): { ok: true; value: number } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === "") {
    return { ok: true, value: defaultMins };
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 5 || n > 720) {
    return {
      ok: false,
      error: `Durasi "${String(raw)}" tidak valid. Gunakan bilangan bulat 5 sampai 720 menit.`,
    };
  }
  return { ok: true, value: n };
}

export function validateMaintenanceId(
  raw: unknown,
): { ok: true; value: MaintenanceItemId } | { ok: false; error: string } {
  const s = String(raw ?? "").trim().toLowerCase();
  const valid: MaintenanceItemId[] = [
    "fan_cleaning",
    "thermal_paste",
    "storage_cleanup",
    "system_updates",
    "battery_care",
  ];
  if (valid.includes(s as MaintenanceItemId)) {
    return { ok: true, value: s as MaintenanceItemId };
  }
  return {
    ok: false,
    error: `ID perawatan "${s}" tidak valid. Pilih: ${valid.join(", ")}.`,
  };
}

/* ============================================================================
 * Unified ActionExecutionService
 * ============================================================================ */

export async function executeGuardedAction<T>(input: {
  action: string;
  source: ActionSource;
  cooldownSeconds?: number;
  hasExplicitApproval?: boolean;
  dryRunSummary?: string;
  execute: () => Promise<{ data?: T; message: string }>;
}): Promise<ActionExecutionResult<T>> {
  const risk = classifyActionRisk(input.action);
  const safety = getSafetySettings();
  const now = Date.now();
  const isAutomated =
    input.source === "scheduler" ||
    input.source === "workflow" ||
    input.source === "dashboard_profile";

  // 1. Universal Blacklist
  if (
    safety.blacklistedActions.some(
      (b) => b.toLowerCase() === input.action.toLowerCase(),
    )
  ) {
    const msg = `Action "${input.action}" masuk blacklist keamanan.`;
    markActionResult(input.action, "failed", msg);
    appendAudit({
      action: input.action,
      source: input.source,
      risk,
      status: "blocked",
      reason: msg,
      createdAt: new Date(now).toISOString(),
    });
    return { status: "blocked", ok: false, message: msg };
  }

  if (risk !== "read-only") {
    // 2. Global Pause
    if (safety.paused && input.source !== "user_panel") {
      const msg = `Automation sedang Pause di Dashboard; "${input.action}" diblokir.`;
      appendAudit({
        action: input.action,
        source: input.source,
        risk,
        status: "blocked",
        reason: msg,
        createdAt: new Date(now).toISOString(),
      });
      return { status: "blocked", ok: false, message: msg };
    }

    // 3. Manual Override blocks background automation / scheduler / workflow
    if (safety.manualOverride && isAutomated) {
      const msg = `Manual override aktif; otomasi "${input.action}" (${input.source}) ditahan.`;
      appendAudit({
        action: input.action,
        source: input.source,
        risk,
        status: "blocked",
        reason: msg,
        createdAt: new Date(now).toISOString(),
      });
      return { status: "blocked", ok: false, message: msg };
    }

    // 4. High-Risk actions require explicit approval
    if (
      risk === "high" &&
      !input.hasExplicitApproval &&
      input.source !== "user_panel"
    ) {
      const msg = `Action high-risk "${input.action}" memerlukan persetujuan eksplisit pengguna.`;
      appendAudit({
        action: input.action,
        source: input.source,
        risk,
        status: "blocked",
        reason: msg,
        createdAt: new Date(now).toISOString(),
      });
      return { status: "blocked", ok: false, message: msg };
    }

    // 5. Cooldown enforcement
    const cd = input.cooldownSeconds ?? 0;
    if (cd > 0 && input.source !== "user_panel") {
      const key = `${input.source}:${input.action}`;
      const last = cooldownMap.get(key) ?? 0;
      if (now - last < cd * 1000) {
        const rem = Math.max(1, Math.ceil((cd * 1000 - (now - last)) / 1000));
        const msg = `Cooldown "${input.action}" masih aktif (${rem} detik tersisa).`;
        appendAudit({
          action: input.action,
          source: input.source,
          risk,
          status: "blocked",
          reason: msg,
          createdAt: new Date(now).toISOString(),
        });
        return { status: "blocked", ok: false, message: msg };
      }
    }

    // 6. Universal Dry-Run enforcement
    if (safety.dryRun && input.source !== "user_panel") {
      const msg =
        input.dryRunSummary ??
        `[Dry-Run] Simulasi "${input.action}" (risk: ${risk}, source: ${input.source}) — tidak dieksekusi.`;
      appendAudit({
        action: input.action,
        source: input.source,
        risk,
        status: "dry-run",
        reason: msg,
        createdAt: new Date(now).toISOString(),
      });
      return { status: "dry-run", ok: true, message: msg };
    }

    if (cd > 0 && input.source !== "user_panel") {
      cooldownMap.set(`${input.source}:${input.action}`, now);
    }
  }

  // 7. Execute & Audit Result
  try {
    const outcome = await input.execute();
    if (risk !== "read-only") {
      markActionResult(input.action, "success", outcome.message);
      appendAudit({
        action: input.action,
        source: input.source,
        risk,
        status: "success",
        reason: outcome.message,
        createdAt: new Date().toISOString(),
      });
    }
    return {
      status: "success",
      ok: true,
      message: outcome.message,
      data: outcome.data,
    };
  } catch (error) {
    const errMsg =
      error instanceof Error ? error.message : `Action "${input.action}" gagal.`;
    markActionResult(input.action, "failed", errMsg);
    appendAudit({
      action: input.action,
      source: input.source,
      risk,
      status: "failed",
      reason: errMsg,
      createdAt: new Date().toISOString(),
    });
    return { status: "failed", ok: false, message: errMsg };
  }
}
