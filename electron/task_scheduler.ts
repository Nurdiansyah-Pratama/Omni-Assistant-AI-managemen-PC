import { powerMonitor } from "electron";
import os from "node:os";
import { getUserDataPath, readJsonFile, writeJsonFile } from "./config";
import { setDashboardManualProfile } from "./dashboard_ui";
import { addDecision } from "./memory_manager";
import { showNotification } from "./notification_service";
import {
  executeGuardedAction,
  validateBatteryMode,
  validateFanMode,
} from "./action_execution_service";
import type { SamsungMode } from "./samsungMagician";
import {
  freeUpMemory,
  getBatteryMode,
  getSystemStatus,
  readBatteryState,
  setBatteryMode,
  setFanMode,
  setPendingBatteryTargetChecker,
  setSamsungMode,
  type BatteryMode,
  type FanMode,
} from "./systemControl";

export type TaskTriggerType =
  | "battery_gte"
  | "battery_lte"
  | "ram_gte"
  | "cpu_temp_gte"
  | "power_plugged"
  | "power_unplugged"
  | "timer";

export type TaskActionType =
  | "set_battery_mode"
  | "set_fan_mode"
  | "set_samsung_mode"
  | "free_memory_safe"
  | "set_profile"
  | "notify";

export type ScheduledTaskStatus =
  | "watching"
  | "waiting_delay"
  | "waiting_approval"
  | "completed"
  | "failed"
  | "paused";

export interface ScheduledTask {
  id: string;
  title: string;
  triggerType: TaskTriggerType;
  threshold?: number;
  delayMinutes: number;
  actionType: TaskActionType;
  actionArgs: Record<string, unknown>;
  repeat: boolean;
  enabled: boolean;
  status: ScheduledTaskStatus;
  waitingReset?: boolean;
  conditionMetAt: string | null;
  executeAt: string | null;
  lastRunAt: string | null;
  lastResult: string | null;
  createdAt: string;
}

export interface CreateScheduledTaskInput {
  title?: string;
  triggerType: TaskTriggerType;
  threshold?: number;
  delayMinutes?: number;
  actionType: TaskActionType;
  actionArgs?: Record<string, unknown>;
  repeat?: boolean;
}

type SchedulerNoticeListener = (notice: {
  id: string;
  taskId: string;
  message: string;
  createdAt: string;
}) => void;

const TASKS_FILE_NAME = "scheduled-tasks.json";
const TICK_INTERVAL_MS = 10_000;
const BATTERY_POLL_INTERVAL_MS = 10_000;
const TEMP_POLL_INTERVAL_MS = 30_000;

let tasks: ScheduledTask[] = [];
let initialized = false;
let tickTimer: NodeJS.Timeout | null = null;
let lastBatteryCheckAt = 0;
let lastTempCheckAt = 0;
let isTickRunning = false;
let rerunEvaluateRequested = false;
let activeTickPromise: Promise<void> | null = null;
const noticeListeners = new Set<SchedulerNoticeListener>();

/**
 * Returns active battery_gte rule waiting for a target above 80% (e.g. 98% or 100%)
 * so background heavy-load / profile battery protection does NOT cut charging to
 * Balanced (80%) prematurely before the user's requested target is reached.
 */
export function getPendingHighBatteryTargetRule(): {
  id: string;
  threshold: number;
  title: string;
} | null {
  if (!initialized) loadTasks();
  const active = tasks.find(
    (t) =>
      t.enabled &&
      (t.status === "watching" || t.status === "waiting_delay") &&
      t.triggerType === "battery_gte" &&
      (t.threshold ?? 100) > 80,
  );
  if (!active) return null;
  return {
    id: active.id,
    threshold: active.threshold ?? 100,
    title: active.title,
  };
}

function getTasksFile() {
  return getUserDataPath(TASKS_FILE_NAME);
}

function loadTasks() {
  const loaded = readJsonFile<ScheduledTask[]>(getTasksFile(), []);
  const rawList = Array.isArray(loaded) ? loaded : [];

  // Auto-clean stale duplicate active battery_gte / battery_lte -> set_battery_mode rules
  // left over from earlier versions (keep only the newest active rule per trigger type).
  const seenActiveBatteryTriggers = new Set<string>();
  let removedDuplicates = false;
  tasks = rawList.filter((item) => {
    const isActiveBatteryRule =
      item.enabled &&
      (item.status === "watching" || item.status === "waiting_delay") &&
      (item.triggerType === "battery_gte" || item.triggerType === "battery_lte") &&
      item.actionType === "set_battery_mode";
    if (!isActiveBatteryRule) return true;
    if (seenActiveBatteryTriggers.has(item.triggerType)) {
      removedDuplicates = true;
      return false;
    }
    seenActiveBatteryTriggers.add(item.triggerType);
    return true;
  });

  if (removedDuplicates) {
    saveTasks();
  }
}

function saveTasks() {
  try {
    writeJsonFile(getTasksFile(), tasks);
  } catch {
    // Never crash on task persistence error
  }
}

function emitNotice(taskId: string, message: string, desktopNotify = true) {
  if (desktopNotify) {
    showNotification("Omni Assistant", message);
  }
  const notice = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    taskId,
    message,
    createdAt: new Date().toISOString(),
  };
  for (const listener of noticeListeners) {
    try {
      listener(notice);
    } catch {}
  }
}

export function onSchedulerNotice(listener: SchedulerNoticeListener) {
  noticeListeners.add(listener);
  return () => {
    noticeListeners.delete(listener);
  };
}

function formatModeLabel(mode: unknown) {
  if (mode === "balanced") return "Balanced (80%)";
  if (mode === "lifespan") return "Maximum Lifespan (60%)";
  if (mode === "full") return "Full Capacity (100%)";
  return String(mode ?? "");
}

function buildDefaultTitle(input: CreateScheduledTaskInput) {
  const delay = Math.max(0, Math.round(input.delayMinutes ?? 0));
  const triggerText =
    input.triggerType === "battery_gte"
      ? `Saat baterai >= ${input.threshold ?? 100}%`
      : input.triggerType === "battery_lte"
        ? `Saat baterai <= ${input.threshold ?? 20}%`
        : input.triggerType === "ram_gte"
          ? `Saat RAM >= ${input.threshold ?? 85}%`
          : input.triggerType === "cpu_temp_gte"
            ? `Saat suhu CPU >= ${input.threshold ?? 85}°C`
            : input.triggerType === "power_plugged"
              ? "Saat charger dicolok"
              : input.triggerType === "power_unplugged"
                ? "Saat charger dicabut"
                : `Setelah ${delay} menit`;

  const waitText =
    input.triggerType !== "timer" && delay > 0 ? ` tunggu ${delay} menit lalu` : "";

  const actionText =
    input.actionType === "set_battery_mode"
      ? `ubah baterai ke ${formatModeLabel(input.actionArgs?.mode ?? "balanced")}`
      : input.actionType === "set_fan_mode"
        ? `ubah kipas ke ${String(input.actionArgs?.mode ?? "standard")}`
        : input.actionType === "set_samsung_mode"
          ? `ubah SSD Samsung ke ${String(input.actionArgs?.mode ?? "balanced")}`
          : input.actionType === "free_memory_safe"
            ? "ringankan RAM aman"
            : input.actionType === "set_profile"
              ? `ubah profil ke ${String(input.actionArgs?.profile ?? "Otomatis")}`
              : `ingatkan: ${String(input.actionArgs?.message ?? "Waktunya cek PC")}`;

  return `${triggerText},${waitText} ${actionText}`.replace(/\s+/g, " ").trim();
}

export function listScheduledTasks(): ScheduledTask[] {
  if (!initialized) loadTasks();
  return tasks.map((t) => ({ ...t }));
}

export function createScheduledTask(
  input: CreateScheduledTaskInput,
  options?: { skipImmediateEvaluate?: boolean },
): ScheduledTask {
  if (!initialized) loadTasks();

  const delayMinutes = Math.max(0, Math.min(24 * 60, Number(input.delayMinutes ?? 0) || 0));
  const now = new Date();
  const isPureTimer = input.triggerType === "timer";
  const effectiveDelay = isPureTimer ? Math.max(1, delayMinutes) : delayMinutes;

  const task: ScheduledTask = {
    id: `task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    title: input.title?.trim() || buildDefaultTitle({ ...input, delayMinutes: effectiveDelay }),
    triggerType: input.triggerType,
    threshold:
      typeof input.threshold === "number" && Number.isFinite(input.threshold)
        ? input.threshold
        : input.triggerType === "battery_gte"
          ? 100
          : input.triggerType === "battery_lte"
            ? 20
            : input.triggerType === "ram_gte"
              ? 85
              : input.triggerType === "cpu_temp_gte"
                ? 85
                : undefined,
    delayMinutes: effectiveDelay,
    actionType: input.actionType,
    actionArgs: input.actionArgs ?? {},
    repeat: isPureTimer ? false : Boolean(input.repeat),
    enabled: true,
    status: isPureTimer ? "waiting_delay" : "watching",
    waitingReset: false,
    conditionMetAt: isPureTimer ? now.toISOString() : null,
    executeAt: isPureTimer
      ? new Date(now.getTime() + effectiveDelay * 60_000).toISOString()
      : null,
    lastRunAt: null,
    lastResult: null,
    createdAt: now.toISOString(),
  };

  // Deduplicate conflicting active battery_gte/battery_lte rules targeting battery mode
  // so old rules (e.g. an earlier 98% or duplicate 100% rule) never collide with the new request!
  if (
    (task.triggerType === "battery_gte" || task.triggerType === "battery_lte") &&
    task.actionType === "set_battery_mode"
  ) {
    tasks = tasks.filter(
      (existing) =>
        !(
          existing.enabled &&
          (existing.status === "watching" || existing.status === "waiting_delay") &&
          existing.triggerType === task.triggerType &&
          existing.actionType === "set_battery_mode"
        ),
    );
  }

  tasks = [task, ...tasks].slice(0, 40);
  saveTasks();
  addDecision(`Tugas otomatis dibuat: ${task.title}`);

  // Immediately evaluate non-timer condition once so if battery is ALREADY at target, it triggers right away!
  if (!isPureTimer && !options?.skipImmediateEvaluate) {
    lastBatteryCheckAt = 0;
    lastTempCheckAt = 0;
    void evaluateTasks();
  }

  return { ...task };
}

export interface PreparedTaskResult {
  task: ScheduledTask;
  currentBatteryPercent: number | null;
  switchedToFullForCharging: boolean;
  fullSwitchWarning: string | null;
}

/**
 * Async helper for chat & tools: creates the rule, waits for immediate evaluation
 * when condition is already met, and ensures charging isn't stuck at 80% when
 * waiting for a 98%/100% target.
 */
export async function createAndPrepareScheduledTask(
  input: CreateScheduledTaskInput,
): Promise<PreparedTaskResult> {
  const created = createScheduledTask(input, { skipImmediateEvaluate: true });
  let currentBatteryPercent: number | null = null;
  let switchedToFullForCharging = false;
  let fullSwitchWarning: string | null = null;

  if (
    created.triggerType === "battery_gte" &&
    created.actionType === "set_battery_mode"
  ) {
    const th = created.threshold ?? 100;
    const batState = await readBatteryState(true);
    currentBatteryPercent = batState.percent;
    const alreadyReached =
      batState.percent !== null &&
      (batState.percent >= th ||
        (th >= 100 && batState.isFullyCharged && batState.percent >= 99));

    if (alreadyReached) {
      lastBatteryCheckAt = 0;
      await evaluateTasks();
    } else if (
      th > 80 &&
      created.actionArgs.mode !== "full" &&
      getBatteryMode() !== "full"
    ) {
      try {
        await setBatteryMode("full", false);
        switchedToFullForCharging = true;
      } catch (error) {
        fullSwitchWarning =
          error instanceof Error
            ? error.message
            : "Mode baterai saat ini masih di bawah 100%; pastikan mode Full Capacity aktif agar baterai bisa mengisi sampai target.";
      }
    }
  } else if (created.triggerType !== "timer") {
    lastTempCheckAt = 0;
    await evaluateTasks();
  }

  const latest = tasks.find((t) => t.id === created.id) ?? created;
  return {
    task: { ...latest },
    currentBatteryPercent,
    switchedToFullForCharging,
    fullSwitchWarning,
  };
}

export function deleteScheduledTask(idOrAll: string): {
  removed: number;
  remaining: ScheduledTask[];
} {
  if (!initialized) loadTasks();
  const key = idOrAll.trim().toLowerCase();
  const before = tasks.length;

  if (key === "all" || key === "semua") {
    tasks = [];
  } else {
    tasks = tasks.filter(
      (t) =>
        t.id.toLowerCase() !== key &&
        !t.title.toLowerCase().includes(key),
    );
  }

  saveTasks();
  return { removed: before - tasks.length, remaining: listScheduledTasks() };
}

export function toggleScheduledTask(id: string, enabled: boolean): ScheduledTask | null {
  if (!initialized) loadTasks();
  const target = tasks.find((t) => t.id === id);
  if (!target) return null;

  target.enabled = enabled;
  if (!enabled) {
    target.status = "paused";
  } else {
    target.waitingReset = false;
    if (target.triggerType === "timer") {
      const now = Date.now();
      target.conditionMetAt = new Date(now).toISOString();
      target.executeAt = new Date(now + Math.max(1, target.delayMinutes) * 60_000).toISOString();
      target.status = "waiting_delay";
    } else {
      target.conditionMetAt = null;
      target.executeAt = null;
      target.status = "watching";
      lastBatteryCheckAt = 0;
    }
  }
  saveTasks();
  if (enabled) void evaluateTasks();
  return { ...target };
}

async function executeTaskAction(task: ScheduledTask) {
  const guarded = await executeGuardedAction({
    action: task.actionType,
    source: "scheduler",
    cooldownSeconds: 15,
    dryRunSummary: `[Dry-Run] Simulasi tugas "${task.title}" (${task.actionType}) — tidak dijalankan.`,
    execute: async () => {
      let resultMessage = "";

      switch (task.actionType) {
        case "set_battery_mode": {
          const valid = validateBatteryMode(task.actionArgs.mode);
          if (!valid.ok) throw new Error(valid.error);
          await setBatteryMode(valid.value, true, 120, "chat");
          resultMessage = `Battery Health Charging dipindahkan ke ${formatModeLabel(valid.value)}.`;
          break;
        }
        case "set_fan_mode": {
          const valid = validateFanMode(task.actionArgs.mode);
          if (!valid.ok) throw new Error(valid.error);
          await setFanMode(valid.value, { isManual: true, durationMinutes: 60, source: "chat" });
          resultMessage = `Mode kipas diubah ke ${valid.value}.`;
          break;
        }
        case "set_samsung_mode": {
          const raw = String(task.actionArgs.mode ?? "").toLowerCase();
          if (raw !== "power-saving" && raw !== "performance" && raw !== "balanced") {
            throw new Error(`Mode SSD Samsung "${raw}" tidak valid.`);
          }
          const mode: SamsungMode = raw;
          await setSamsungMode(mode);
          resultMessage = `Mode Samsung SSD diubah ke ${mode}.`;
          break;
        }
        case "free_memory_safe": {
          const res = await freeUpMemory();
          resultMessage = res.message;
          break;
        }
        case "set_profile": {
          const profile =
            typeof task.actionArgs.profile === "string" &&
            task.actionArgs.profile.trim()
              ? task.actionArgs.profile.trim()
              : null;
          await setDashboardManualProfile(profile);
          resultMessage = profile
            ? `Profil diubah ke ${profile}.`
            : "Profil dikembalikan ke Otomatis.";
          break;
        }
        case "notify": {
          const msg =
            String(task.actionArgs.message ?? "").trim() ||
            `Pengingat jadwal: ${task.title}`;
          resultMessage = msg;
          break;
        }
      }

      return { message: resultMessage };
    },
  });

  if (guarded.status === "blocked") {
    if (task.lastResult !== guarded.message) {
      task.lastResult = guarded.message;
      saveTasks();
    }
    return;
  }

  task.lastRunAt = new Date().toISOString();
  task.lastResult = guarded.message;
  task.conditionMetAt = null;
  task.executeAt = null;

  if (guarded.status === "failed") {
    task.status = "failed";
    task.enabled = false;
    saveTasks();
    emitNotice(task.id, `⚠️ Tugas "${task.title}" gagal: ${guarded.message}`);
    return;
  }

  if (task.repeat) {
    task.status = "watching";
    task.waitingReset = true;
  } else {
    task.status = "completed";
    task.enabled = false;
  }

  saveTasks();
  addDecision(`Tugas otomatis selesai (${task.title}): ${guarded.message}`);
  emitNotice(
    task.id,
    guarded.status === "dry-run"
      ? `🧪 ${guarded.message}`
      : `✅ ${guarded.message}`,
  );
}

async function triggerTaskCondition(task: ScheduledTask, reasonDetail: string) {
  if (task.delayMinutes <= 0) {
    await executeTaskAction(task);
    return;
  }

  const now = Date.now();
  const executeAt = new Date(now + task.delayMinutes * 60_000);
  task.status = "waiting_delay";
  task.conditionMetAt = new Date(now).toISOString();
  task.executeAt = executeAt.toISOString();
  task.lastResult = `${reasonDetail}. Menunggu ${task.delayMinutes} menit (eksekusi pukul ${executeAt.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })}).`;
  saveTasks();

  emitNotice(
    task.id,
    `⏳ ${reasonDetail}. Omni akan menjalankan "${task.title}" dalam ${task.delayMinutes} menit.`,
  );
}

export async function evaluateTasks(): Promise<void> {
  if (isTickRunning && activeTickPromise) {
    rerunEvaluateRequested = true;
    await activeTickPromise;
    return;
  }

  const runLoop = async () => {
    do {
      rerunEvaluateRequested = false;
      const activeTasks = tasks.filter(
        (t) =>
          t.enabled &&
          (t.status === "watching" || t.status === "waiting_delay"),
      );
      // ZERO OVERHEAD when no tasks are active!
      if (activeTasks.length === 0) break;

      const now = Date.now();

      // 1. Check any waiting_delay timers first (0 PowerShell cost!)
      for (const task of activeTasks) {
        if (task.status === "waiting_delay" && task.executeAt) {
          const execMs = Date.parse(task.executeAt);
          if (Number.isFinite(execMs) && now - execMs > 12 * 3600 * 1000) {
            task.status = "failed";
            task.enabled = false;
            task.conditionMetAt = null;
            task.executeAt = null;
            task.lastResult =
              "Jadwal kedaluwarsa (>12 jam melewati waktu eksekusi).";
            saveTasks();
            continue;
          }
          if (now >= execMs) {
            await executeTaskAction(task);
          }
        }
      }

      // Re-filter watching tasks
      const watchingTasks = tasks.filter(
        (t) => t.enabled && t.status === "watching",
      );
      if (watchingTasks.length === 0) continue;

      // 2. Zero-cost RAM triggers using Node os module
      const needsRam = watchingTasks.some((t) => t.triggerType === "ram_gte");
      if (needsRam) {
        const total = os.totalmem();
        const free = os.freemem();
        const ramPct = Math.round(((total - free) / total) * 100);
        for (const task of watchingTasks) {
          if (task.triggerType !== "ram_gte") continue;
          const th = task.threshold ?? 85;
          if (task.waitingReset) {
            if (ramPct <= th - 8) {
              task.waitingReset = false;
              saveTasks();
            }
            continue;
          }
          if (ramPct >= th) {
            await triggerTaskCondition(task, `RAM mencapai ${ramPct}%`);
          }
        }
      }

      // 3. Battery % triggers (throttled to every 10s, ONLY if a battery rule is watching!)
      const batteryTasks = watchingTasks.filter(
        (t) => t.triggerType === "battery_gte" || t.triggerType === "battery_lte",
      );
      if (
        batteryTasks.length > 0 &&
        now - lastBatteryCheckAt >= BATTERY_POLL_INTERVAL_MS
      ) {
        lastBatteryCheckAt = now;
        const batState = await readBatteryState(true);
        const batteryPct = batState.percent;
        if (batteryPct !== null) {
          const currentBatteryMode = getBatteryMode();
          for (const task of batteryTasks) {
            const th = task.threshold ?? (task.triggerType === "battery_gte" ? 100 : 20);
            // On ASUS laptops, EC/Windows often reports 99% with BatteryStatus=3 (Fully Charged)
            const reachedTarget =
              batteryPct >= th ||
              (th >= 100 && batState.isFullyCharged && batteryPct >= 99);

            if (task.triggerType === "battery_gte") {
              if (task.waitingReset) {
                // Re-arm once battery drops below threshold-5 OR user switches back to Full Capacity mode
                if (
                  batteryPct <= th - 5 ||
                  (task.actionType === "set_battery_mode" &&
                    task.actionArgs.mode !== "full" &&
                    currentBatteryMode === "full" &&
                    !reachedTarget)
                ) {
                  task.waitingReset = false;
                  saveTasks();
                }
                continue;
              }
              if (reachedTarget) {
                const label =
                  th >= 100 && batteryPct < 100
                    ? `Baterai penuh (${batteryPct}% Fully Charged)`
                    : `Baterai mencapai ${batteryPct}%`;
                await triggerTaskCondition(task, label);
              }
            } else if (task.triggerType === "battery_lte") {
              if (task.waitingReset) {
                if (batteryPct >= th + 5) {
                  task.waitingReset = false;
                  saveTasks();
                }
                continue;
              }
              if (batteryPct <= th) {
                await triggerTaskCondition(task, `Baterai turun ke ${batteryPct}%`);
              }
            }
          }
        }
      }

      // 4. CPU Temp triggers (throttled to every 30s, ONLY if a temp rule is watching!)
      const tempTasks = watchingTasks.filter(
        (t) => t.triggerType === "cpu_temp_gte",
      );
      if (tempTasks.length > 0 && now - lastTempCheckAt >= TEMP_POLL_INTERVAL_MS) {
        lastTempCheckAt = now;
        const status = await getSystemStatus();
        const temp = status.temperatureCelsius;
        if (temp !== null) {
          for (const task of tempTasks) {
            const th = task.threshold ?? 85;
            if (task.waitingReset) {
              if (temp <= th - 8) {
                task.waitingReset = false;
                saveTasks();
              }
              continue;
            }
            if (temp >= th) {
              await triggerTaskCondition(task, `Suhu CPU mencapai ${temp.toFixed(0)}°C`);
            }
          }
        }
      }
    } while (rerunEvaluateRequested);
  };

  isTickRunning = true;
  activeTickPromise = runLoop().finally(() => {
    isTickRunning = false;
    activeTickPromise = null;
  });
  await activeTickPromise;
}

async function handlePowerEvent(type: "power_plugged" | "power_unplugged") {
  const matching = tasks.filter(
    (t) => t.enabled && t.status === "watching" && t.triggerType === type,
  );
  for (const task of matching) {
    await triggerTaskCondition(
      task,
      type === "power_plugged" ? "Charger terhubung" : "Charger dicabut",
    );
  }
}

export function initializeTaskScheduler() {
  if (initialized) return;
  initialized = true;
  loadTasks();
  setPendingBatteryTargetChecker(getPendingHighBatteryTargetRule);

  powerMonitor.on("on-ac", () => {
    void handlePowerEvent("power_plugged");
  });
  powerMonitor.on("on-battery", () => {
    void handlePowerEvent("power_unplugged");
  });

  if (tickTimer) clearInterval(tickTimer);
  tickTimer = setInterval(() => {
    void evaluateTasks();
  }, TICK_INTERVAL_MS);

  // Run one initial evaluation in case a persisted timer expired while Omni was closed
  void evaluateTasks();
}

export function stopTaskScheduler() {
  if (tickTimer) {
    clearInterval(tickTimer);
    tickTimer = null;
  }
}

export function formatRemainingTime(executeAt: string | null) {
  if (!executeAt) return null;
  const diffMs = Date.parse(executeAt) - Date.now();
  if (diffMs <= 0) return "sebentar lagi";
  const totalMin = Math.ceil(diffMs / 60_000);
  if (totalMin < 60) return `${totalMin} menit lagi`;
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins > 0 ? `${hrs} jam ${mins} menit lagi` : `${hrs} jam lagi`;
}

export function isDirectNaturalTaskCommand(rawText: string): boolean {
  const text = rawText.trim().toLowerCase();
  if (!text) return false;
  // Do not hijack informational questions like "apa bedanya balanced mode?"
  if (
    text.endsWith("?") ||
    /^(apa|apakah|kenapa|mengapa|bagaimana|gimana|jelaskan|bedanya|bolehkah|bisakah)\b/.test(
      text,
    )
  ) {
    return false;
  }
  return parseNaturalTaskInstruction(rawText) !== null;
}

/**
 * Lightweight Indonesian natural-language parser so common commands like
 * "kalo udah 100% baterai biarkan dulu sejam lalu ganti ke balanced mode"
 * work instantly even offline or via `/auto`.
 */
export function parseNaturalTaskInstruction(
  rawText: string,
): CreateScheduledTaskInput | null {
  const text = rawText.trim().toLowerCase();
  if (!text) return null;

  // 1. Extract delay duration (sejam / 1 jam / 30 menit / 1.5 jam)
  let delayMinutes = 0;
  const hourMatch = text.match(/(\d+(?:[.,]\d+)?)\s*jam/);
  const minMatch = text.match(/(\d+)\s*(?:menit|mnt|min)/);
  if (hourMatch) {
    delayMinutes += Math.round(Number(hourMatch[1].replace(",", ".")) * 60);
  } else if (/\bsejam\b/.test(text)) {
    delayMinutes += 60;
  }
  if (minMatch) {
    delayMinutes += Number(minMatch[1]);
  }

  // 2. Detect repeat intent
  const repeat = /\b(setiap|tiap|selalu|rutin|otomatis terus)\b/.test(text);

  // 3. Detect action
  let actionType: TaskActionType | null = null;
  let actionArgs: Record<string, unknown> = {};

  if (
    (/\b(balanced|seimbang)\b/.test(text) ||
      /(?:ke|jadi|menjadi|mode)\s*80\s*%/.test(text)) &&
    !/\bssd\b/.test(text)
  ) {
    actionType = "set_battery_mode";
    actionArgs = { mode: "balanced" };
  } else if (
    /\b(lifespan|maximum lifespan|hemat baterai)\b/.test(text) ||
    /(?:ke|jadi|menjadi|mode)\s*60\s*%/.test(text)
  ) {
    actionType = "set_battery_mode";
    actionArgs = { mode: "lifespan" };
  } else if (
    /\b(full capacity|mode full|cas penuh)\b/.test(text) ||
    /(?:ke|jadi|menjadi|mode)\s*(?:full\b|100\s*%)/.test(text)
  ) {
    actionType = "set_battery_mode";
    actionArgs = { mode: "full" };
  } else if (/\b(kipas|fan)\b/.test(text)) {
    actionType = "set_fan_mode";
    actionArgs = {
      mode: /\b(performance|kencang|maksimal|turbo)\b/.test(text)
        ? "performance"
        : "standard",
    };
  } else if (/\b(ringankan ram|bersihkan ram|trim ram|free ram)\b/.test(text)) {
    actionType = "free_memory_safe";
  } else if (/\b(ingatkan|ingat|notif|notifikasi|alarm|beri tahu|kasih tahu)\b/.test(text)) {
    actionType = "notify";
    const msgMatch = rawText.match(/(?:ingatkan|notif|notifikasi|kasih tahu|beri tahu)\s+(?:saya\s+)?(.+)/i);
    actionArgs = {
      message: msgMatch?.[1]?.trim() || rawText.trim(),
    };
  }

  if (!actionType) return null;

  // 4. Detect trigger
  const pctMatch = text.match(/(\d{1,3})\s*%/);
  const pctVal = pctMatch ? Math.min(100, Math.max(1, Number(pctMatch[1]))) : undefined;
  const hasConditionIntent =
    /\b(kalo|kalau|jika|bila|saat|pas|ketika|nanti|sudah|udah|udh|sampai|sampe|mencapai|penuh|dibawah|di bawah|kurang dari|turun|low|habis)\b|>=|<=/.test(
      text,
    );
  const mentionsBattery = /\b(baterai|batre|batrai|battery|cas|penuh)\b/.test(text);
  const impliedBatteryPercentTrigger =
    actionType === "set_battery_mode" &&
    pctVal !== undefined &&
    hasConditionIntent &&
    !/\b(ram|cpu|gpu|suhu)\b/.test(text);

  if (mentionsBattery || impliedBatteryPercentTrigger) {
    if (/\b(dibawah|di bawah|kurang dari|<=|turun|low|habis)\b/.test(text)) {
      return {
        triggerType: "battery_lte",
        threshold: pctVal ?? 20,
        delayMinutes,
        actionType,
        actionArgs,
        repeat,
      };
    }
    if (
      hasConditionIntent &&
      (pctVal !== undefined || /\b(penuh|full|100)\b/.test(text))
    ) {
      return {
        triggerType: "battery_gte",
        threshold: pctVal ?? 100,
        delayMinutes,
        actionType,
        actionArgs,
        repeat,
      };
    }
  }

  if (
    /\b(colok|dicolok|pasang charger)\b/.test(text) ||
    (/\bcharge\b/.test(text) && hasConditionIntent)
  ) {
    return {
      triggerType: "power_plugged",
      delayMinutes,
      actionType,
      actionArgs,
      repeat,
    };
  }

  if (/\b(cabut|dicabut|lepas charger|unplug)\b/.test(text)) {
    return {
      triggerType: "power_unplugged",
      delayMinutes,
      actionType,
      actionArgs,
      repeat,
    };
  }

  if (/\bram\b/.test(text) && pctVal !== undefined) {
    return {
      triggerType: "ram_gte",
      threshold: pctVal,
      delayMinutes,
      actionType,
      actionArgs,
      repeat,
    };
  }

  const tempMatch = text.match(/(\d{2,3})\s*(?:c|°c|derajat)/);
  if (/\b(suhu|panas|cpu)\b/.test(text) && tempMatch) {
    return {
      triggerType: "cpu_temp_gte",
      threshold: Number(tempMatch[1]),
      delayMinutes,
      actionType,
      actionArgs,
      repeat,
    };
  }

  // Only treat bare duration as a delayed countdown timer when user asks to run AFTER
  // the delay ("30 menit lagi", "setelah 1 jam", "tunggu 30 menit") or for reminders ("notify").
  // Immediate temporary overrides ("ubah kipas ke performance 30 menit", "cas full selama 1 jam")
  // belong to direct system control so they execute NOW for N minutes and then return to Auto!
  const hasFutureDelayCue =
    /\b(setelah|tunggu|biarkan|biarin|nanti|lagi|habis|dalam|dlm|sehabis|sesudah)\b/.test(
      text,
    );
  if (delayMinutes > 0 && (actionType === "notify" || hasFutureDelayCue)) {
    return {
      triggerType: "timer",
      delayMinutes,
      actionType,
      actionArgs,
      repeat: false,
    };
  }

  return null;
}
