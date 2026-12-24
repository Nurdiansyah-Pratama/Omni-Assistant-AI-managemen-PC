import { clipboard, desktopCapturer, screen } from "electron";
import { getDashboardSnapshot, setDashboardManualProfile } from "../dashboard_ui";
import {
  addDecision,
  addUserNote,
  getMemoryInsights,
  getUserNotes,
} from "../memory_manager";
import {
  executeGuardedAction,
  validateBatteryMode,
  validateDurationMinutes,
  validateFanMode,
  validateMaintenanceId,
} from "../action_execution_service";
import {
  freeUpMemory,
  getSystemStatus,
  openAiStudioCamera,
  openGHelper,
  restoreAutoControl,
  setBatteryMode,
  setDisplayRefreshRateControl,
  setFanMode,
  syncNowWithGHelper,
  type BatteryMode,
  type FanMode,
} from "../systemControl";
import {
  createAndPrepareScheduledTask,
  deleteScheduledTask,
  formatRemainingTime,
  listScheduledTasks,
  parseNaturalTaskInstruction,
  type TaskActionType,
  type TaskTriggerType,
} from "../task_scheduler";
import {
  getTaskManagerSnapshot,
  listInstalledApps,
  openMicrosoftPcManager,
  openWindowsTaskManager,
  requestUserApproval,
} from "../pc_manager_bridge";
import {
  formatHardwareCareGuidesMarkdown,
  formatLaptopHealthMarkdown,
  getLaptopHealthReport,
  markMaintenanceDone,
  type MaintenanceItemId,
} from "../laptop_care";
import {
  getStartupAppStatus,
  setStartupAppEnabled,
} from "../startup_manager";
import { analyzeScreenshot, type VisionMode } from "../vision";
import { getVisionSettings } from "../visionSettings";
import { logAiEvent } from "./ai_logger";

export interface ExecutedToolAction {
  tool: string;
  summary: string;
  ok: boolean;
}

export interface ParsedToolCall {
  name: string;
  args: Record<string, unknown>;
}

function redactSensitiveText(text: string) {
  return text.replace(
    /(password|passwd|token|api[_ -]?key|secret|bearer)\s*[:=]\s*\S+/gi,
    "$1: [REDACTED]",
  );
}

function formatTaskListMarkdown() {
  const all = listScheduledTasks();
  if (all.length === 0) {
    return "Belum ada perintah otomatis atau jadwal aktif. Contoh: ketik `/auto kalau baterai 100% biarkan 1 jam lalu pindah ke balanced mode`.";
  }

  return all
    .map((t, idx) => {
      const rem =
        t.status === "waiting_delay" ? formatRemainingTime(t.executeAt) : null;
      const badge =
        t.status === "watching"
          ? "Memantau"
          : t.status === "waiting_delay"
            ? `Countdown (${rem ?? "sebentar lagi"})`
            : t.status === "completed"
              ? "Selesai"
              : t.status === "failed"
                ? "Gagal"
                : "Pause";
      const repeatLabel = t.repeat ? " · Berulang" : " · Sekali";
      return `${idx + 1}. **${t.title}** — _${badge}${repeatLabel}_ (\`${t.id}\`)${t.lastResult ? `\n   _${t.lastResult}_` : ""}`;
    })
    .join("\n");
}

export async function buildLiveContextSummary(): Promise<{
  contextSummary: string;
  memoryNotes: string[];
}> {
  const notes = getUserNotes()
    .slice(-10)
    .map((item) => item.note);

  try {
    const [snapshot, status, health] = await Promise.all([
      getDashboardSnapshot().catch(() => null),
      getSystemStatus().catch(() => null),
      getLaptopHealthReport(false).catch(() => null),
    ]);

    const lines: string[] = [
      `Waktu lokal: ${new Date().toLocaleString("id-ID")}`,
    ];

    if (snapshot?.profile?.activeProfile?.name) {
      lines.push(`Profil aktif: ${snapshot.profile.activeProfile.name}`);
    }
    if (snapshot?.context) {
      if (snapshot.context.activeApp) {
        lines.push(`Aplikasi aktif: ${snapshot.context.activeApp}`);
      }
      if (snapshot.context.detectedActivity) {
        lines.push(`Aktivitas terdeteksi: ${snapshot.context.detectedActivity}`);
      }
    }
    if (status) {
      lines.push(
        `RAM terpakai: ${status.memoryUsedPercent}% (tersedia ${status.memoryAvailableMb} MB)`,
      );
      if (status.temperatureCelsius !== null) {
        lines.push(
          `Suhu CPU: ${status.temperatureCelsius} C (${status.temperatureSource})`,
        );
      }
      if (status.cpuLoadPercent !== null) {
        lines.push(`Beban CPU: ${status.cpuLoadPercent}%`);
      }
      if (status.gpuName) {
        const gpuDetail =
          status.gpuLoadPercent !== null ? `${status.gpuLoadPercent}%` : "aktif";
        lines.push(`GPU: ${status.gpuName} (${gpuDetail})`);
      }
      const batPct =
        status.batteryPercent !== null ? `${status.batteryPercent}% · ` : "";
      lines.push(
        `Baterai: ${batPct}${status.onBattery ? "Pakai Baterai" : "Adaptor AC"} | Mode cas: ${status.batteryMode} | Fan: ${status.fanMode}`,
      );
      if (status.display?.currentHz) {
        lines.push(
          `Layar: ${status.display.width}x${status.display.height} @ ${status.display.currentHz} Hz (Auto 60/120 Hz: ${status.display.autoRefreshRateEnabled ? "Aktif" : "Nonaktif"})`,
        );
      }
      if (status.ghelper?.installed) {
        lines.push(
          `G-Helper: ${status.ghelper.running ? "Aktif" : "Terpasang"} · Sinkron 2 arah: ${status.ghelper.syncEnabled ? "ON" : "OFF"}`,
        );
      }
      if (status.topMemoryProcesses.length > 0) {
        const top = status.topMemoryProcesses
          .slice(0, 3)
          .map((p) => `${p.name} (${p.memoryMb} MB)`)
          .join(", ");
        lines.push(`Proses RAM terbesar: ${top}`);
      }
    }

    if (health) {
      const batHealth =
        health.batteryHealth.healthPercent !== null
          ? `Kesehatan baterai ${health.batteryHealth.healthPercent}%`
          : "Kesehatan baterai tidak terbaca";
      const dueItems = health.maintenance
        .filter((m) => m.status === "due" || m.status === "urgent")
        .map((m) => m.title);
      lines.push(
        `Kesehatan Mesin Laptop: ${health.overallScore}/100 (${health.grade}) · ${batHealth} · ${health.thermal.thermalDiagnosis}`,
      );
      if (dueItems.length > 0) {
        lines.push(`Perawatan jatuh tempo/disarankan: ${dueItems.join(", ")}`);
      }
    }

    const activeTasks = listScheduledTasks().filter(
      (t) => t.enabled && (t.status === "watching" || t.status === "waiting_delay"),
    );
    if (activeTasks.length > 0) {
      lines.push(
        `Perintah otomatis aktif (${activeTasks.length}): ${activeTasks
          .slice(0, 3)
          .map((t) => t.title)
          .join("; ")}`,
      );
    }

    return {
      contextSummary: lines.join("\n"),
      memoryNotes: notes,
    };
  } catch {
    return {
      contextSummary: `Waktu lokal: ${new Date().toLocaleString("id-ID")}`,
      memoryNotes: notes,
    };
  }
}

export function extractToolCall(text: string): ParsedToolCall | null {
  const cleaned = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const match = cleaned.match(/<omni_tool>\s*([\s\S]*?)\s*<\/omni_tool>/i);
  if (!match) return null;

  try {
    const parsed = JSON.parse(match[1]) as {
      name?: unknown;
      args?: unknown;
    };
    if (typeof parsed.name !== "string" || !parsed.name.trim()) return null;
    const args =
      parsed.args && typeof parsed.args === "object" && !Array.isArray(parsed.args)
        ? (parsed.args as Record<string, unknown>)
        : {};
    return { name: parsed.name.trim(), args };
  } catch {
    return null;
  }
}

export function stripToolBlocks(text: string) {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<omni_tool>[\s\S]*?<\/omni_tool>/gi, "")
    .trim();
}

export async function executeAgentTool(call: ParsedToolCall): Promise<{
  action: ExecutedToolAction;
  outputForModel: string;
}> {
  const tool = call.name;
  logAiEvent("tool_executed", { tool });

  try {
    switch (tool) {
      case "get_system_status": {
        const status = await getSystemStatus();
        const top = status.topMemoryProcesses
          .slice(0, 5)
          .map((p) => `${p.name}: ${p.memoryMb} MB`)
          .join(", ");
        const batText =
          status.batteryPercent !== null
            ? `${status.batteryPercent}% (${status.onBattery ? "Baterai" : "Adaptor AC"}), mode ${status.batteryMode}`
            : `${status.onBattery ? "Baterai" : "Adaptor AC"}, mode ${status.batteryMode}`;
        const report = [
          `CPU Temp: ${status.temperatureCelsius !== null ? `${status.temperatureCelsius} C (${status.temperatureSource})` : "tidak terbaca"}`,
          `CPU Load: ${status.cpuLoadPercent !== null ? `${status.cpuLoadPercent}%` : "tidak terbaca"}`,
          `GPU: ${status.gpuName ?? "tidak terdeteksi"} (load: ${status.gpuLoadPercent ?? "?"}%, temp: ${status.gpuTemperatureCelsius ?? "tidak diekspos"})`,
          `RAM: ${status.memoryUsedPercent}% terpakai (tersedia ${status.memoryAvailableMb} MB)`,
          `Fan: ${status.fanMode} (${status.fanRpm ? `${status.fanRpm} RPM` : status.fanSource})`,
          `Baterai: ${batText}`,
          `Beban Sistem: ${status.workloadSummary}`,
          `Layar OLED: ${status.display?.currentHz ? `${status.display.width}x${status.display.height} @ ${status.display.currentHz} Hz (Auto: ${status.display.autoRefreshRateEnabled ? "ON" : "OFF"})` : "tidak terbaca"}`,
          `G-Helper Sync: ${status.ghelper?.installed ? `${status.ghelper.running ? "Berjalan" : "Terpasang"} · Sync ${status.ghelper.syncEnabled ? "Aktif" : "Nonaktif"}` : "belum terpasang"}`,
          `AI Studio Camera: ${status.aiStudioCamera?.installed ? (status.aiStudioCamera.running ? "Sedang Berjalan" : "Siap Dibuka") : "belum ditemukan"}`,
          `SSD Samsung: ${status.samsungMagician.driveName ?? "tidak terdeteksi"}, mode ${status.samsungMagician.currentMode ?? "tidak diketahui"}`,
          `Top RAM: ${top || "tidak tersedia"}`,
        ].join("\n");

        return {
          action: {
            tool,
            summary: `Membaca status PC (Baterai ${status.batteryPercent ?? "-"}%, RAM ${status.memoryUsedPercent}%)`,
            ok: true,
          },
          outputForModel: report,
        };
      }

      case "get_laptop_health": {
        const report = await getLaptopHealthReport(false);
        return {
          action: {
            tool,
            summary: `Skor kesehatan laptop: ${report.overallScore}/100 (${report.grade})`,
            ok: true,
          },
          outputForModel: formatLaptopHealthMarkdown(report),
        };
      }

      case "record_maintenance_done": {
        const validId = validateMaintenanceId(call.args.itemId);
        if (!validId.ok) {
          return {
            action: { tool, summary: validId.error, ok: false },
            outputForModel: validId.error,
          };
        }
        const itemId = validId.value;
        const note =
          typeof call.args.note === "string" ? call.args.note : undefined;
        const guarded = await executeGuardedAction({
          action: "record_maintenance_done",
          source: "chat",
          execute: async () => {
            const updated = await markMaintenanceDone(itemId, note);
            const item = updated.maintenance.find((m) => m.id === itemId);
            addDecision(`Perawatan selesai dicatat: ${item?.title ?? itemId}`);
            return {
              data: { item, updated },
              message: `Jadwal perawatan "${item?.title ?? itemId}" sudah ditandai selesai hari ini. Skor kesehatan laptop kini ${updated.overallScore}/100 (${updated.grade}).`,
            };
          },
        });
        return {
          action: {
            tool,
            summary: guarded.message,
            ok: guarded.ok,
          },
          outputForModel: guarded.message,
        };
      }

      case "free_memory_safe": {
        const guarded = await executeGuardedAction({
          action: "free_memory_safe",
          source: "chat",
          cooldownSeconds: 20,
          execute: async () => {
            const res = await freeUpMemory();
            addDecision(`Agent chat cleanup RAM: ${res.message}`);
            return { message: res.message };
          },
        });
        return {
          action: {
            tool,
            summary: guarded.message,
            ok: guarded.ok,
          },
          outputForModel: guarded.message,
        };
      }

      case "set_fan_mode": {
        const validMode = validateFanMode(call.args.mode);
        if (!validMode.ok) {
          return {
            action: { tool, summary: validMode.error, ok: false },
            outputForModel: validMode.error,
          };
        }
        const validDur = validateDurationMinutes(call.args.durationMinutes, 60);
        if (!validDur.ok) {
          return {
            action: { tool, summary: validDur.error, ok: false },
            outputForModel: validDur.error,
          };
        }
        const mode = validMode.value;
        const durationMinutes = validDur.value;
        const guarded = await executeGuardedAction({
          action: "set_fan_mode",
          source: "chat",
          dryRunSummary: `[Dry-Run] Simulasi ubah kipas ke ${mode} (${durationMinutes} mnt).`,
          execute: async () => {
            await setFanMode(mode, { isManual: true, durationMinutes, source: "chat" });
            addDecision(`Agent chat mengubah fan ke ${mode} (${durationMinutes} mnt)`);
            return {
              message: `Mode kipas berhasil diubah ke ${mode === "performance" ? "Performance" : "Standard"} selama ${durationMinutes} menit. Setelah selesai akan otomatis kembali ke kontrol otomatis Omni.`,
            };
          },
        });
        return {
          action: {
            tool,
            summary:
              guarded.status === "success"
                ? `Mode kipas → ${mode === "performance" ? "Performance" : "Standard"} (${durationMinutes} mnt)`
                : guarded.message,
            ok: guarded.ok,
          },
          outputForModel: guarded.message,
        };
      }

      case "set_battery_mode": {
        const validMode = validateBatteryMode(call.args.mode);
        if (!validMode.ok) {
          return {
            action: { tool, summary: validMode.error, ok: false },
            outputForModel: validMode.error,
          };
        }
        const validDur = validateDurationMinutes(call.args.durationMinutes, 90);
        if (!validDur.ok) {
          return {
            action: { tool, summary: validDur.error, ok: false },
            outputForModel: validDur.error,
          };
        }
        const mode = validMode.value;
        const durationMinutes = validDur.value;
        const label =
          mode === "full"
            ? "Full Capacity (100%)"
            : mode === "lifespan"
              ? "Maximum Lifespan (60%)"
              : "Balanced (80%)";
        const guarded = await executeGuardedAction({
          action: "set_battery_mode",
          source: "chat",
          dryRunSummary: `[Dry-Run] Simulasi ubah baterai ke ${label} (${durationMinutes} mnt).`,
          execute: async () => {
            await setBatteryMode(mode, true, durationMinutes, "chat");
            addDecision(`Agent chat mengubah baterai ke ${label} (${durationMinutes} mnt)`);
            return {
              message: `Mode baterai berhasil diubah ke ${label} selama ${durationMinutes} menit, setelah itu otomatis kembali ke proteksi otomatis Omni.`,
            };
          },
        });
        return {
          action: {
            tool,
            summary:
              guarded.status === "success"
                ? `Baterai → ${label} (${durationMinutes} mnt)`
                : guarded.message,
            ok: guarded.ok,
          },
          outputForModel: guarded.message,
        };
      }

      case "restore_auto_control": {
        const rawTarget = String(call.args.target ?? "all").toLowerCase();
        const target: "all" | "fan" | "battery" =
          rawTarget === "fan" || rawTarget === "battery" ? rawTarget : "all";
        const res = restoreAutoControl(target);
        if (target === "all") {
          await setDashboardManualProfile(null).catch(() => {});
        }
        return {
          action: {
            tool,
            summary: res.message,
            ok: true,
          },
          outputForModel: `${res.message} Omni sekarang kembali mengatur kipas, baterai, layar 60/120 Hz, dan profil secara otomatis menyesuaikan kondisi laptop.`,
        };
      }

      case "set_display_refresh_rate": {
        const hz = Number(call.args.hz);
        if (!Number.isFinite(hz) || hz < 30 || hz > 480) {
          return {
            action: {
              tool,
              summary: "Refresh rate tidak valid (gunakan 60 atau 120 Hz).",
              ok: false,
            },
            outputForModel: "Parameter hz harus angka valid (misal 60 atau 120).",
          };
        }
        const rawDur = Number(call.args.durationMinutes);
        const durationMinutes =
          Number.isFinite(rawDur) && rawDur >= 5
            ? Math.min(720, Math.round(rawDur))
            : 60;
        const res = await setDisplayRefreshRateControl(hz, {
          isManual: true,
          durationMinutes,
        });
        addDecision(`Refresh rate → ${res.currentHz} Hz (${durationMinutes} mnt)`);
        return {
          action: {
            tool,
            summary: `Layar → ${res.currentHz} Hz`,
            ok: true,
          },
          outputForModel: `${res.message} (override manual ${durationMinutes} menit, setelah itu kembali otomatis 60 Hz saat baterai ↔ 120 Hz saat charger; G-Helper ikut tersinkron).`,
        };
      }

      case "sync_ghelper": {
        const res = await syncNowWithGHelper();
        addDecision(res.message);
        return {
          action: {
            tool,
            summary: res.message,
            ok: true,
          },
          outputForModel: res.message,
        };
      }

      case "open_ghelper": {
        const msg = await openGHelper();
        return {
          action: { tool, summary: msg, ok: true },
          outputForModel: msg,
        };
      }

      case "open_ai_studio_camera": {
        const msg = await openAiStudioCamera();
        return {
          action: { tool, summary: msg, ok: true },
          outputForModel: `${msg} Pilih "OBS Virtual Camera" di Discord/Zoom/Google Meet setelah mengaktifkan Virtual Camera di AI Studio Camera.`,
        };
      }

      case "create_scheduled_task": {
        const validTriggers: TaskTriggerType[] = [
          "battery_gte",
          "battery_lte",
          "ram_gte",
          "cpu_temp_gte",
          "power_plugged",
          "power_unplugged",
          "timer",
        ];
        const validActions: TaskActionType[] = [
          "set_battery_mode",
          "set_fan_mode",
          "set_samsung_mode",
          "free_memory_safe",
          "set_profile",
          "notify",
        ];

        const triggerType = validTriggers.includes(
          call.args.triggerType as TaskTriggerType,
        )
          ? (call.args.triggerType as TaskTriggerType)
          : "timer";
        const actionType = validActions.includes(
          call.args.actionType as TaskActionType,
        )
          ? (call.args.actionType as TaskActionType)
          : "notify";

        const prepared = await createAndPrepareScheduledTask({
          title: typeof call.args.title === "string" ? call.args.title : undefined,
          triggerType,
          threshold:
            typeof call.args.threshold === "number"
              ? call.args.threshold
              : Number.isFinite(Number(call.args.threshold))
                ? Number(call.args.threshold)
                : undefined,
          delayMinutes:
            typeof call.args.delayMinutes === "number"
              ? call.args.delayMinutes
              : Number.isFinite(Number(call.args.delayMinutes))
                ? Number(call.args.delayMinutes)
                : 0,
          actionType,
          actionArgs:
            call.args.actionArgs &&
            typeof call.args.actionArgs === "object" &&
            !Array.isArray(call.args.actionArgs)
              ? (call.args.actionArgs as Record<string, unknown>)
              : {},
          repeat: Boolean(call.args.repeat),
        });
        const created = prepared.task;

        const rem =
          created.status === "waiting_delay"
            ? ` (eksekusi ${formatRemainingTime(created.executeAt)})`
            : "";

        return {
          action: {
            tool,
            summary:
              created.status === "completed"
                ? `Langsung selesai: ${created.lastResult ?? created.title}`
                : created.status === "failed"
                  ? `Gagal: ${created.lastResult ?? created.title}`
                  : `Jadwal aktif: ${created.title}`,
            ok: created.status !== "failed",
          },
          outputForModel: `Perintah otomatis diproses!\nID: ${created.id}\nAturan: ${created.title}\nStatus: ${created.status}${rem}${created.lastResult ? `\nHasil: ${created.lastResult}` : ""}${prepared.currentBatteryPercent !== null ? `\nBaterai saat ini: ${prepared.currentBatteryPercent}%` : ""}${prepared.switchedToFullForCharging ? "\nMode cas dinaikkan sementara ke Full Capacity (100%) dan otomatisasi beban berat ditahan dulu hingga target tercapai." : ""}${prepared.fullSwitchWarning ? `\nPeringatan: ${prepared.fullSwitchWarning}` : ""}\nBerulang: ${created.repeat ? "Ya" : "Sekali jalan"}.`,
        };
      }

      case "list_scheduled_tasks": {
        const all = listScheduledTasks();
        return {
          action: {
            tool,
            summary: `Memuat ${all.length} perintah otomatis`,
            ok: true,
          },
          outputForModel: formatTaskListMarkdown(),
        };
      }

      case "delete_scheduled_task": {
        const key = String(call.args.id ?? "all");
        const res = deleteScheduledTask(key);
        return {
          action: {
            tool,
            summary:
              res.removed > 0
                ? `Menghapus ${res.removed} perintah otomatis`
                : "Tidak ada perintah yang cocok",
            ok: res.removed > 0,
          },
          outputForModel:
            res.removed > 0
              ? `Berhasil menghapus ${res.removed} perintah otomatis. Tersisa ${res.remaining.length} tugas.`
              : `Tidak ditemukan tugas dengan ID/kata kunci "${key}".`,
        };
      }

      case "set_profile": {
        const name =
          typeof call.args.profile === "string" && call.args.profile.trim()
            ? call.args.profile.trim()
            : null;
        await setDashboardManualProfile(name);
        return {
          action: {
            tool,
            summary: name ? `Profil diubah ke ${name}` : "Profil dikembalikan ke mode Otomatis",
            ok: true,
          },
          outputForModel: name
            ? `Profil manual diubah ke "${name}".`
            : "Profil dikembalikan ke mode otomatis.",
        };
      }

      case "set_windows_startup": {
        const enabled = Boolean(call.args.enabled);
        const guarded = await executeGuardedAction({
          action: "set_windows_startup",
          source: "chat",
          execute: async () => {
            const status = await setStartupAppEnabled(enabled);
            addDecision(
              enabled
                ? "Omni didaftarkan ke Windows Startup Apps"
                : "Omni dihapus dari Windows Startup Apps",
            );
            return {
              message: `${status.message}${status.executablePath ? ` (${status.executablePath})` : ""}`,
            };
          },
        });
        return {
          action: {
            tool,
            summary: guarded.message,
            ok: guarded.ok,
          },
          outputForModel: guarded.message,
        };
      }

      case "inspect_task_manager": {
        const snap = await getTaskManagerSnapshot(true);
        const topList = snap.topProcesses
          .slice(0, 8)
          .map(
            (p) =>
              `- ${p.name} (PID ${p.pid}): ${p.memoryMb} MB, CPU ${p.cpuSeconds}s, Prio: ${p.priority}${p.protected ? " [Sistem Dilindungi]" : ""}`,
          )
          .join("\n");
        const startupList = snap.startupApps
          .slice(0, 8)
          .map((s) => `- ${s.name} (${s.location})`)
          .join("\n");
        const pcmStatus = snap.pcManager.installed
          ? `Terpasang (Service: ${snap.pcManager.serviceRunning ? "Aktif" : "Nonaktif"})`
          : "Tidak terpasang";
        const report = [
          `Microsoft PC Manager: ${pcmStatus}`,
          `Disk C: bebas ${snap.systemDriveFreeGb ?? "?"} GB / ${snap.systemDriveTotalGb ?? "?"} GB`,
          `File Temp (%TEMP%): ${snap.tempJunkMb} MB (${snap.tempJunkFiles} file)`,
          `Top Proses Task Manager:\n${topList || "- Tidak terbaca"}`,
          `Startup Apps (${snap.startupApps.length}):\n${startupList || "- Tidak ada"}`,
        ].join("\n\n");

        return {
          action: {
            tool,
            summary: `Membaca Task Manager (${snap.topProcesses.length} proses, Temp ${snap.tempJunkMb} MB)`,
            ok: true,
          },
          outputForModel: report,
        };
      }

      case "list_installed_apps": {
        const query =
          typeof call.args.query === "string" ? call.args.query.trim() : "";
        const apps = await listInstalledApps(query);
        const lines = apps
          .slice(0, 15)
          .map(
            (a) =>
              `- ${a.name}${a.version ? ` v${a.version}` : ""}${a.sizeMb ? ` (${a.sizeMb} MB)` : ""}${a.publisher ? ` · ${a.publisher}` : ""}`,
          )
          .join("\n");
        return {
          action: {
            tool,
            summary: `Menemukan ${apps.length} aplikasi terpasang`,
            ok: true,
          },
          outputForModel:
            apps.length > 0
              ? `Aplikasi terpasang${query ? ` (filter: "${query}")` : ""}:\n${lines}`
              : `Tidak ditemukan aplikasi yang cocok dengan "${query}".`,
        };
      }

      case "open_pc_manager": {
        const msg = await openMicrosoftPcManager();
        return {
          action: { tool, summary: msg, ok: true },
          outputForModel: msg,
        };
      }

      case "open_task_manager": {
        const msg = await openWindowsTaskManager();
        return {
          action: { tool, summary: msg, ok: true },
          outputForModel: msg,
        };
      }

      case "request_set_process_priority": {
        const processName = String(call.args.processName ?? "").trim();
        const pid = Number(call.args.pid) || undefined;
        const priority = String(call.args.priority ?? "BelowNormal");
        const reason = String(
          call.args.reason ?? "Menyesuaikan prioritas proses agar PC lebih lancar.",
        );
        const approval = requestUserApproval({
          actionType: "set_process_priority",
          title: `Ubah prioritas ke ${priority}`,
          target: processName || `PID ${pid}`,
          reason,
          risk: "low",
          payload: { processName, pid, priority },
        });
        return {
          action: {
            tool,
            summary:
              approval.status === "pending"
                ? `Menunggu izin Anda: ubah prioritas ${approval.target}`
                : approval.resultMessage || "Ditolak",
            ok: approval.status === "pending",
          },
          outputForModel:
            approval.status === "pending"
              ? `Permintaan izin telah ditampilkan kepada user (ID: ${approval.id}) untuk mengubah prioritas "${approval.target}" ke ${priority}. Jelaskan ke user agar klik tombol "Izinkan & Jalankan" di banner izin jika setuju.`
              : `Permintaan ditolak otomatis: ${approval.resultMessage}`,
        };
      }

      case "request_end_process": {
        const processName = String(call.args.processName ?? "").trim();
        const pid = Number(call.args.pid) || undefined;
        const reason = String(
          call.args.reason ?? "Menutup proses yang membebani RAM/CPU.",
        );
        const approval = requestUserApproval({
          actionType: "end_process",
          title: "Tutup Proses (Task Manager)",
          target: processName || `PID ${pid}`,
          reason,
          risk: "medium",
          payload: { processName, pid },
        });
        return {
          action: {
            tool,
            summary:
              approval.status === "pending"
                ? `Menunggu izin Anda: tutup ${approval.target}`
                : approval.resultMessage || "Ditolak",
            ok: approval.status === "pending",
          },
          outputForModel:
            approval.status === "pending"
              ? `Permintaan izin telah dikirim ke banner konfirmasi user (ID: ${approval.id}) untuk menutup "${approval.target}". Belum dieksekusi sampai user menekan tombol "Izinkan & Jalankan".`
              : `Permintaan ditolak otomatis: ${approval.resultMessage}`,
        };
      }

      case "request_clean_temp": {
        const snap = await getTaskManagerSnapshot();
        const viaPcManager = call.args.viaPcManager !== false;
        const reason = String(
          call.args.reason ?? "Membersihkan file sementara untuk mengosongkan penyimpanan.",
        );
        const approval = requestUserApproval({
          actionType: "clean_temp_files",
          title: viaPcManager
            ? "Hapus File Temp & Buka Microsoft PC Manager"
            : "Hapus File Temp (%TEMP%)",
          target: `${snap.tempJunkMb} MB (${snap.tempJunkFiles} file)`,
          reason,
          risk: "medium",
          viaPcManager,
          payload: { tempJunkMb: snap.tempJunkMb, tempJunkFiles: snap.tempJunkFiles },
        });
        return {
          action: {
            tool,
            summary: `Menunggu izin Anda: hapus temp ${snap.tempJunkMb} MB`,
            ok: true,
          },
          outputForModel: `Permintaan izin penghapusan file temp (${snap.tempJunkMb} MB, ${snap.tempJunkFiles} file) sudah ditampilkan ke user (ID: ${approval.id}). File TIDAK dihapus sebelum user klik "Izinkan & Jalankan".`,
        };
      }

      case "request_disable_startup": {
        const appName = String(call.args.appName ?? "").trim();
        const reason = String(
          call.args.reason ?? "Mempercepat waktu startup Windows.",
        );
        const approval = requestUserApproval({
          actionType: "disable_startup_app",
          title: "Nonaktifkan Aplikasi Startup",
          target: appName,
          reason,
          risk: "medium",
          payload: { appName },
        });
        return {
          action: {
            tool,
            summary: `Menunggu izin Anda: nonaktifkan startup ${appName}`,
            ok: true,
          },
          outputForModel: `Permintaan izin untuk menonaktifkan startup "${appName}" telah dikirim (ID: ${approval.id}). Belum diubah sampai user mengklik "Izinkan & Jalankan".`,
        };
      }

      case "request_uninstall_app": {
        const appName = String(call.args.appName ?? "").trim();
        const viaPcManager = call.args.viaPcManager !== false;
        const reason = String(
          call.args.reason ?? "Menghapus aplikasi yang tidak lagi digunakan.",
        );
        const approval = requestUserApproval({
          actionType: "uninstall_app",
          title: viaPcManager
            ? "Uninstall Aplikasi via Microsoft PC Manager"
            : "Uninstall Aplikasi via Windows",
          target: appName || "Aplikasi terpilih",
          reason,
          risk: "high",
          viaPcManager,
          payload: { appName },
        });
        return {
          action: {
            tool,
            summary: `Menunggu izin Anda: uninstall ${approval.target}`,
            ok: true,
          },
          outputForModel: `Permintaan izin uninstall "${approval.target}" lewat Microsoft PC Manager sudah ditampilkan ke user (ID: ${approval.id}). Tidak ada aplikasi yang di-uninstall sebelum user memberi izin eksplisit.`,
        };
      }

      case "read_clipboard": {
        const raw = clipboard.readText().trim();
        if (!raw) {
          return {
            action: {
              tool,
              summary: "Clipboard kosong (tidak ada teks)",
              ok: false,
            },
            outputForModel: "Clipboard saat ini kosong atau tidak berisi teks.",
          };
        }
        const safe = redactSensitiveText(raw).slice(0, 8_000);
        return {
          action: {
            tool,
            summary: `Membaca clipboard (${safe.length} karakter)`,
            ok: true,
          },
          outputForModel: `Isi clipboard user:\n---\n${safe}\n---`,
        };
      }

      case "save_memory_note": {
        const note = String(call.args.note ?? "").trim();
        const saved = addUserNote(note);
        if (!saved.ok) {
          return {
            action: { tool, summary: saved.reason, ok: false },
            outputForModel: `Gagal menyimpan catatan: ${saved.reason}`,
          };
        }
        return {
          action: {
            tool,
            summary: saved.duplicate
              ? `Catatan sudah tersimpan sebelumnya`
              : `Mengingat: "${saved.note}"`,
            ok: true,
          },
          outputForModel: `Catatan berhasil disimpan di memori jangka panjang: "${saved.note}".`,
        };
      }

      case "list_memory_notes": {
        const notes = getUserNotes();
        const insights = getMemoryInsights();
        const list =
          notes.length > 0
            ? notes.map((n, i) => `${i + 1}. ${n.note}`).join("\n")
            : "Belum ada catatan pribadi tersimpan.";
        const summary = [
          "Catatan memori user:",
          list,
          insights.topProfiles.length
            ? `Profil tersering: ${insights.topProfiles.join(", ")}`
            : "",
          insights.topApps.length
            ? `App tersering: ${insights.topApps.slice(0, 4).join(", ")}`
            : "",
        ]
          .filter(Boolean)
          .join("\n");
        return {
          action: {
            tool,
            summary: `Memuat ${notes.length} catatan memori`,
            ok: true,
          },
          outputForModel: summary,
        };
      }

      case "analyze_screen": {
        const rawMode = String(call.args.mode ?? "general");
        const mode: VisionMode =
          rawMode === "coding" || rawMode === "design" ? rawMode : "general";
        const focus =
          typeof call.args.focus === "string" ? call.args.focus : undefined;

        const cursorPoint = screen.getCursorScreenPoint();
        const display = screen.getDisplayNearestPoint(cursorPoint);
        const sources = await desktopCapturer.getSources({
          types: ["screen"],
          thumbnailSize: display.size,
          fetchWindowIcons: false,
        });
        const source =
          sources.find((item) => item.display_id === String(display.id)) ??
          sources[0];

        if (!source) {
          return {
            action: { tool, summary: "Gagal mengambil screenshot", ok: false },
            outputForModel: "Tidak dapat mengambil screenshot layar saat ini.",
          };
        }

        const settings = getVisionSettings();
        const result = await analyzeScreenshot({
          image: source.thumbnail,
          mode,
          userPrompt: focus,
          settings,
        });

        return {
          action: {
            tool,
            summary: `Menganalisis layar (${mode}, via ${result.provider})`,
            ok: true,
          },
          outputForModel: `Hasil analisis screenshot (${result.provider}):\n${result.analysis}`,
        };
      }

      default:
        return {
          action: {
            tool,
            summary: `Tool "${tool}" tidak dikenal`,
            ok: false,
          },
          outputForModel: `Tool "${tool}" tidak tersedia.`,
        };
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Eksekusi tool gagal.";
    return {
      action: { tool, summary: msg, ok: false },
      outputForModel: `Error saat menjalankan ${tool}: ${msg}`,
    };
  }
}

/**
 * Instant offline-capable slash commands so core desktop utilities & task rules
 * work even without an API key or with zero token latency.
 */
export async function tryHandleLocalSlashCommand(rawContent: string): Promise<{
  handled: boolean;
  message?: string;
  toolActions?: ExecutedToolAction[];
}> {
  const trimmed = rawContent.trim();
  if (!trimmed.startsWith("/")) return { handled: false };

  const [cmdRaw, ...rest] = trimmed.split(/\s+/);
  const cmd = cmdRaw.toLowerCase();
  const arg = rest.join(" ").trim();

  if (cmd === "/help") {
    return {
      handled: true,
      message: [
        "### Perintah Cepat Omni Assistant",
        "- `/status` — Cek baterai %, suhu CPU, RAM, GPU, kipas & top proses (offline)",
        "- `/rawat` — Laporan skor kesehatan mesin, baterai, SSD, tren suhu & jadwal perawatan",
        "- `/tips [kipas|paste|pad|baterai]` — Panduan bersihkan kipas & rekomendasi thermal paste/pad terbaik",
        "- `/done <kipas|paste|storage|update|baterai>` — Tandai perawatan selesai & reset jadwal",
        "- `/startup [on|off]` — Cek atau aktifkan/matikan Omni di Windows Startup Apps",
        "- `/otomatis` — Kembalikan kipas, baterai & profil ke mode otomatis penuh Omni",
        "- `/taskmgr` — Inspeksi Task Manager, Startup Apps, file temp & status Microsoft PC Manager",
        "- `/pcmanager` — Buka aplikasi Microsoft PC Manager",
        "- `/apps [nama]` — Cari aplikasi terpasang di Windows",
        "- `/cleanup` — Minta izin hapus file temp/sampah bersama Microsoft PC Manager",
        "- `/uninstall <nama>` — Minta izin uninstall aplikasi lewat Microsoft PC Manager",
        "- `/auto <perintah>` — Buat perintah otomatis/jadwal (mis. `/auto kalau baterai 100% tunggu 1 jam lalu pindah ke balanced`)",
        "- `/tasks` — Lihat semua perintah otomatis & sisa countdown",
        "- `/cancel <id|all>` — Hapus perintah otomatis",
        "- `/ram` — Ringankan RAM proses background secara aman",
        "- `/screen [fokus]` — Ambil screenshot & analisis layar via Vision AI",
        "- `/clipboard` — Baca isi teks clipboard saat ini",
        "- `/remember <catatan>` — Simpan preferensi/catatan ke memori lokal",
        "- `/notes` — Lihat daftar catatan memori yang tersimpan",
        "",
        "**Shortcut Global Windows:**",
        "- `Ctrl+Shift+Space` — Buka/Tutup Omni Chat",
        "- `Ctrl+Shift+S` — Analisis Layar Cepat",
        "- `Ctrl+Shift+V` — Tanya Omni tentang isi Clipboard",
      ].join("\n"),
    };
  }

  if (cmd === "/status") {
    const res = await executeAgentTool({ name: "get_system_status", args: {} });
    return {
      handled: true,
      message: `### Status PC Real-Time\n${res.outputForModel
        .split("\n")
        .map((line) => `- ${line}`)
        .join("\n")}`,
      toolActions: [res.action],
    };
  }

  if (cmd === "/rawat" || cmd === "/health" || cmd === "/perawatan") {
    const res = await executeAgentTool({ name: "get_laptop_health", args: {} });
    return {
      handled: true,
      message: res.outputForModel,
      toolActions: [res.action],
    };
  }

  if (cmd === "/tips" || cmd === "/paste" || cmd === "/kipas") {
    const topic =
      arg || (cmd === "/paste" ? "paste pad" : cmd === "/kipas" ? "kipas" : "");
    return {
      handled: true,
      message: formatHardwareCareGuidesMarkdown(topic),
      toolActions: [
        {
          tool: "get_laptop_health",
          summary: "Menampilkan panduan perawatan mesin & thermal",
          ok: true,
        },
      ],
    };
  }

  if (cmd === "/done") {
    const q = arg.toLowerCase();
    let itemId: MaintenanceItemId | null = null;
    if (/kipas|fan|debu/.test(q)) itemId = "fan_cleaning";
    else if (/paste|pasta|pad|thermal|repaste/.test(q)) itemId = "thermal_paste";
    else if (/storage|disk|temp|sampah/.test(q)) itemId = "storage_cleanup";
    else if (/update|bios|driver/.test(q)) itemId = "system_updates";
    else if (/baterai|batre|battery/.test(q)) itemId = "battery_care";

    if (!itemId) {
      return {
        handled: true,
        message:
          "Gunakan: `/done kipas`, `/done paste`, `/done storage`, `/done update`, atau `/done baterai` untuk menandai perawatan sudah selesai.",
      };
    }

    const res = await executeAgentTool({
      name: "record_maintenance_done",
      args: { itemId },
    });
    return {
      handled: true,
      message: `✅ ${res.outputForModel}`,
      toolActions: [res.action],
    };
  }

  if (cmd === "/taskmgr") {
    const res = await executeAgentTool({
      name: "inspect_task_manager",
      args: {},
    });
    return {
      handled: true,
      message: `### Inspeksi Task Manager & Microsoft PC Manager\n${res.outputForModel}\n\n_Ketik \`/cleanup\` untuk minta izin bersihkan temp, \`/apps\` untuk cek aplikasi terpasang, atau \`/pcmanager\` untuk membuka Microsoft PC Manager._`,
      toolActions: [res.action],
    };
  }

  if (cmd === "/pcmanager") {
    const res = await executeAgentTool({ name: "open_pc_manager", args: {} });
    return {
      handled: true,
      message: `**Microsoft PC Manager** dibuka. Omni juga siap membantu cek proses Task Manager atau meminta izin sebelum menghapus file temp / uninstall aplikasi.`,
      toolActions: [res.action],
    };
  }

  if (cmd === "/apps") {
    const res = await executeAgentTool({
      name: "list_installed_apps",
      args: { query: arg },
    });
    return {
      handled: true,
      message: `### Daftar Aplikasi Terpasang\n${res.outputForModel}\n\n_Untuk uninstall dengan izin, ketik \`/uninstall <nama aplikasi>\`._`,
      toolActions: [res.action],
    };
  }

  if (cmd === "/cleanup") {
    const res = await executeAgentTool({
      name: "request_clean_temp",
      args: {
        viaPcManager: true,
        reason: arg || "Pembersihan file temp & kerja sama dengan Microsoft PC Manager.",
      },
    });
    return {
      handled: true,
      message: `🛡️ **Membutuhkan Izin Anda**\nSaya telah menyiapkan permintaan penghapusan file temp (\`%TEMP%\`) dan pembukaan Microsoft PC Manager.\nSilakan klik **Izinkan & Jalankan** atau **Tolak** pada kotak izin di atas chat.`,
      toolActions: [res.action],
    };
  }

  if (cmd === "/uninstall") {
    if (!arg) {
      return {
        handled: true,
        message: "Gunakan format: `/uninstall <nama aplikasi>` (contoh: `/uninstall Spotify`). Omni akan selalu meminta izin Anda terlebih dahulu.",
      };
    }
    const res = await executeAgentTool({
      name: "request_uninstall_app",
      args: {
        appName: arg,
        viaPcManager: true,
        reason: "Permintaan uninstall aplikasi melalui Microsoft PC Manager atas perintah user.",
      },
    });
    return {
      handled: true,
      message: `🛡️ **Membutuhkan Izin Anda**\nPermintaan uninstall **${arg}** lewat Microsoft PC Manager sudah dibuat.\nTidak ada perubahan yang dilakukan sampai Anda menekan **Izinkan & Jalankan** pada kotak izin di atas chat.`,
      toolActions: [res.action],
    };
  }

  if (cmd === "/tasks") {
    return {
      handled: true,
      message: `### Daftar Perintah Otomatis\n${formatTaskListMarkdown()}`,
      toolActions: [
        {
          tool: "list_scheduled_tasks",
          summary: `Memuat ${listScheduledTasks().length} perintah otomatis`,
          ok: true,
        },
      ],
    };
  }

  if (cmd === "/auto") {
    if (!arg) {
      return {
        handled: true,
        message:
          "Contoh penggunaan:\n- `/auto kalau baterai 100% langsung pindah ke balanced mode`\n- `/auto kalau baterai 100% biarkan 1 jam lalu ganti ke balanced mode`\n- `/auto 30 menit lagi ubah kipas ke standard`\n- `/auto 15 menit lagi ingatkan saya istirahat`",
      };
    }
    const parsed = parseNaturalTaskInstruction(arg);
    if (!parsed) {
      return {
        handled: true,
        message:
          "Saya belum menangkap kondisi/aksinya. Coba contoh seperti:\n- `/auto kalau baterai 100% langsung pindah ke balanced`\n- `/auto kalau baterai 100% tunggu 1 jam lalu pindah ke balanced`\n- `/auto 30 menit lagi ingatkan saya istirahat`",
      };
    }
    const prepared = await createAndPrepareScheduledTask(parsed);
    const created = prepared.task;
    const rem =
      created.status === "waiting_delay"
        ? ` (${formatRemainingTime(created.executeAt)})`
        : "";
    return {
      handled: true,
      message: `### Perintah Otomatis Aktif\n- **Aturan:** ${created.title}\n- **Mode:** ${created.repeat ? "Berulang" : "Sekali jalan"}\n- **Status:** ${created.status === "completed" ? `✅ ${created.lastResult ?? "Selesai"}` : created.status === "failed" ? `⚠️ ${created.lastResult ?? "Gagal"}` : created.status === "waiting_delay" ? `⏳ Menunggu countdown${rem}` : "👀 Memantau kondisi"}${prepared.currentBatteryPercent !== null ? `\n- **Baterai saat ini:** ${prepared.currentBatteryPercent}%` : ""}\n- **ID:** \`${created.id}\`\n\n_Cek status kapan saja dengan \`/tasks\`._`,
      toolActions: [
        {
          tool: "create_scheduled_task",
          summary: `Jadwal aktif: ${created.title}`,
          ok: created.status !== "failed",
        },
      ],
    };
  }

  if (cmd === "/cancel") {
    const key = arg || "all";
    const res = deleteScheduledTask(key);
    return {
      handled: true,
      message:
        res.removed > 0
          ? `Berhasil membatalkan **${res.removed}** perintah otomatis.`
          : `Tidak ditemukan perintah otomatis yang cocok dengan \`${key}\`. Cek dengan \`/tasks\`.`,
      toolActions: [
        {
          tool: "delete_scheduled_task",
          summary: `Dihapus: ${res.removed}`,
          ok: res.removed > 0,
        },
      ],
    };
  }

  if (cmd === "/startup") {
    const q = arg.toLowerCase();
    const formatMode = (mode: "elevated_task" | "registry" | "disabled") =>
      mode === "elevated_task"
        ? "✅ Auto-Admin Boot (Windows Task Scheduler · tanpa pop-up UAC)"
        : mode === "registry"
          ? "✅ Startup Standar (HKCU Registry · non-admin)"
          : "⚪ Nonaktif";
    if (q === "on" || q === "aktif" || q === "enable") {
      const status = await setStartupAppEnabled(true);
      return {
        handled: true,
        message: `✅ **Windows Startup Diaktifkan**\n- **Mode:** ${formatMode(status.mode)}\n- **Sesi Saat Ini:** ${status.isAdmin ? "✅ Administrator" : "⚠️ Standar"}\n- **Keterangan:** ${status.message}\n- **Target:** \`${status.executablePath ?? "-"}\``,
        toolActions: [
          {
            tool: "set_windows_startup",
            summary:
              status.mode === "elevated_task"
                ? "Auto-Admin Boot aktif (Task Scheduler)"
                : "Aktif di Windows Startup Apps",
            ok: true,
          },
        ],
      };
    }
    if (q === "off" || q === "mati" || q === "disable") {
      const status = await setStartupAppEnabled(false);
      return {
        handled: true,
        message: `🛑 **Windows Startup Dinonaktifkan**\n- **Mode:** ${formatMode(status.mode)}\n- **Keterangan:** ${status.message}`,
        toolActions: [
          {
            tool: "set_windows_startup",
            summary: "Dinonaktifkan dari Windows Startup",
            ok: true,
          },
        ],
      };
    }
    const status = await getStartupAppStatus();
    return {
      handled: true,
      message: `### Status Auto-Start Windows & Hak Akses\n- **Mode Startup:** ${formatMode(status.mode)}\n- **Sesi Saat Ini:** ${status.isAdmin ? "✅ Administrator (ASUS WMI siap)" : "⚠️ Mode Standar"}\n- **Keterangan:** ${status.message}\n- **Target:** \`${status.executablePath ?? "-"}\`\n\n_Ketik \`/startup on\` untuk mengaktifkan atau \`/startup off\` untuk mematikan._`,
    };
  }

  if (cmd === "/otomatis" || cmd === "/auto-reset") {
    const res = await executeAgentTool({
      name: "restore_auto_control",
      args: { target: "all" },
    });
    return {
      handled: true,
      message: `${res.outputForModel}`,
      toolActions: [res.action],
    };
  }

  if (cmd === "/ram") {
    const res = await freeUpMemory();
    addDecision(`Slash command /ram: ${res.message}`);
    return {
      handled: true,
      message: `**Pembersihan RAM Selesai**\n${res.message}`,
      toolActions: [{ tool: "free_memory_safe", summary: res.message, ok: true }],
    };
  }

  if (cmd === "/remember") {
    if (!arg) {
      return {
        handled: true,
        message: "Gunakan format: `/remember Saya lebih suka jawaban singkat dengan contoh TypeScript`",
      };
    }
    const res = await executeAgentTool({
      name: "save_memory_note",
      args: { note: arg },
    });
    return {
      handled: true,
      message: res.action.ok
        ? `Tersimpan di memori lokal: **${arg}**`
        : `Gagal menyimpan: ${res.action.summary}`,
      toolActions: [res.action],
    };
  }

  if (cmd === "/notes") {
    const res = await executeAgentTool({ name: "list_memory_notes", args: {} });
    return {
      handled: true,
      message: res.outputForModel,
      toolActions: [res.action],
    };
  }

  if (cmd === "/clipboard") {
    const res = await executeAgentTool({ name: "read_clipboard", args: {} });
    return {
      handled: true,
      message: res.action.ok
        ? `### Isi Clipboard\n\`\`\`text\n${clipboard.readText().trim().slice(0, 1500)}\n\`\`\`\n_Ketik pertanyaan lanjutan tentang teks di atas, atau tekan \`Ctrl+Shift+V\`._`
        : "Clipboard saat ini kosong.",
      toolActions: [res.action],
    };
  }

  if (cmd === "/screen") {
    const res = await executeAgentTool({
      name: "analyze_screen",
      args: { mode: "general", focus: arg || undefined },
    });
    return {
      handled: true,
      message: res.outputForModel,
      toolActions: [res.action],
    };
  }

  return { handled: false };
}

function extractInlineDurationMinutes(text: string): number | undefined {
  const jamMatch = text.match(
    /(?:selama|untuk|buat|sekitar|dulu)?\s*(\d+(?:[.,]\d+)?)\s*(?:jam|hour|hr)\b/i,
  );
  if (jamMatch) {
    const val = Number(jamMatch[1].replace(",", "."));
    if (Number.isFinite(val) && val > 0) return Math.round(val * 60);
  }
  if (/\bsejam\b/i.test(text)) return 60;
  const menitMatch = text.match(
    /(?:selama|untuk|buat|sekitar|dulu)?\s*(\d+)\s*(?:menit|mnt|min)\b/i,
  );
  if (menitMatch) {
    const val = Number(menitMatch[1]);
    if (Number.isFinite(val) && val > 0) return val;
  }
  if (/\b(sebentar|bentar)\b/i.test(text)) return 30;
  return undefined;
}

/**
 * Handles direct natural Indonesian/English chat commands for changing fan mode,
 * battery mode, or returning to full automatic control — works instantly both
 * online and offline without requiring rigid preset buttons.
 */
export async function tryHandleDirectChatSystemControl(
  rawContent: string,
): Promise<{
  handled: boolean;
  message?: string;
  toolActions?: ExecutedToolAction[];
}> {
  const trimmed = rawContent.trim();
  if (!trimmed || trimmed.startsWith("/") || trimmed.length > 260) {
    return { handled: false };
  }

  const text = trimmed.toLowerCase();

  // Leave questions & explanations to the AI
  if (
    /^(apa|apakah|kenapa|mengapa|bagaimana|gimana|jelaskan|bedanya|lebih\s+bagus|mana\s+yang|rekomendasi)\b/.test(
      text,
    ) ||
    (trimmed.endsWith("?") &&
      !/\b(ganti|ubah|pindah|set|atur|kenceng|pelan|turun|naik|balik|kembalikan|cas\s+penuh|aktifkan)\b/.test(
        text,
      ))
  ) {
    return { handled: false };
  }

  // Leave conditional / future-scheduled instructions to the Task Scheduler
  if (
    /\b(kalau|kalo|jika|saat|ketika|bila|pas\s+baterai|setelah\s+\d|tunggu\s+\d|biarkan\s+\d|biarin\s+\d|\d+\s*(?:menit|jam)\s+lagi)\b/.test(
      text,
    )
  ) {
    return { handled: false };
  }

  // 1. Restore full automatic control ("balik ke otomatis lagi", "balik sistem otomatis",
  // "kembali ke mode otomatis", "kembalikan semua pengaturan ke otomatis", "otomatisin lagi", dll.)
  const isAiOrStartupAutoTopic =
    /\b(ai|provider|gemini|openai|ollama|claude|huggingface|startup|boot|jadwal)\b/.test(
      text,
    ) && !/\b(kipas|fan|baterai|batre|batrai|battery|sistem|pengaturan|profil)\b/.test(text);

  const wantsRestoreAuto =
    !isAiOrStartupAutoTopic &&
    (/\b(balik\w*|kembali\w*|reset|normalin|otomatisin|serahkan|terserah)\b/.test(text) &&
      /\b(otomatis|auto|omni|kamu)\b/.test(text) ||
      /\b((?:mode|sistem)\s+(?:otomatis|auto)\s+(?:aja|saja|lagi)|atur\s+(?:sistem\s+)?otomatis\s*(?:aja|saja|lagi)?|biar\s+(?:sistem\s+)?otomatis(?:\s+lagi)?|pindah\w*\s+(?:ke\s+)?(?:mode\s+|sistem\s+)?(?:otomatis|auto))\b/.test(
        text,
      ));

  if (wantsRestoreAuto) {
    const mentionsFan = /\b(kipas|fan)\b/.test(text);
    const mentionsBat = /\b(baterai|batre|batrai|battery|cas)\b/.test(text);
    const target: "all" | "fan" | "battery" =
      mentionsFan && !mentionsBat
        ? "fan"
        : mentionsBat && !mentionsFan
          ? "battery"
          : "all";

    const res = await executeAgentTool({
      name: "restore_auto_control",
      args: { target },
    });
    return {
      handled: true,
      message: `Siap! ${res.outputForModel}`,
      toolActions: [res.action],
    };
  }

  // 1b. Direct Safe RAM cleanup ("ringankan ram", "bersihkan ram")
  if (
    /\b(ringankan|bersihkan|bersihin|legakan|kosongkan|trim|free|boost)\s+ram\b/.test(
      text,
    )
  ) {
    const res = await executeAgentTool({ name: "free_memory_safe", args: {} });
    return {
      handled: true,
      message: `${res.action.ok ? "Siap! " : ""}${res.outputForModel}`,
      toolActions: [res.action],
    };
  }

  // 1c. Direct live PC status check ("cek status pc", "cek suhu laptop", "cek kondisi laptop")
  if (
    /^(?:tolong\s+)?(?:cek|periksa|lihat|tampilkan|info)\s+(?:status|kondisi|suhu|baterai|ram|kipas)(?:\s+(?:pc|laptop|sistem|sekarang|saat ini))*$/i.test(
      text.replace(/[.!]+$/, "").trim(),
    )
  ) {
    const res = await executeAgentTool({ name: "get_system_status", args: {} });
    return {
      handled: true,
      message: `### Status PC Real-Time\n${res.outputForModel
        .split("\n")
        .map((line) => `- ${line}`)
        .join("\n")}`,
      toolActions: [res.action],
    };
  }

  // 1d. Direct manual profile switch ("aktifkan profil gaming", "pindah ke profil coding")
  const profileMatch = text.match(
    /\b(?:aktifkan|pindah\w*|ubah|ganti|set|pakai|pake)\s+(?:ke\s+)?profil\s+(coding|gaming|idle)\b/i,
  );
  if (profileMatch?.[1]) {
    const profName =
      profileMatch[1].charAt(0).toUpperCase() +
      profileMatch[1].slice(1).toLowerCase();
    const res = await executeAgentTool({
      name: "set_profile",
      args: { profile: profName },
    });
    return {
      handled: true,
      message: `Siap! ${res.outputForModel}\n\n_Bilang **"balik otomatis"** kapan saja agar Omni kembali memilih profil otomatis._`,
      toolActions: [res.action],
    };
  }

  // 1e. Direct Display Refresh Rate control ("layar 60 hz", "ubah refresh rate ke 120hz")
  const hzMatch = text.match(/\b(60|90|120|144|165|240)\s*hz\b/i);
  if (
    hzMatch &&
    /\b(layar|screen|monitor|refresh|hz|ganti|ubah|pindah|set|atur|turun|naik|pakai|pake|mode)\b/i.test(
      text,
    )
  ) {
    const targetHz = Number(hzMatch[1]);
    const dur = extractInlineDurationMinutes(text);
    const res = await executeAgentTool({
      name: "set_display_refresh_rate",
      args: { hz: targetHz, durationMinutes: dur },
    });
    return {
      handled: true,
      message: `${res.action.ok ? "Siap! " : ""}${res.outputForModel}`,
      toolActions: [res.action],
    };
  }

  // 1f. Direct G-Helper sync / open & AI Studio Camera launch
  if (
    /\b(sinkron\w*|sync)\b/.test(text) &&
    /\b(g-?helper|my\s*asus|asus)\b/.test(text)
  ) {
    const res = await executeAgentTool({ name: "sync_ghelper", args: {} });
    return {
      handled: true,
      message: res.outputForModel,
      toolActions: [res.action],
    };
  }
  if (/\b(buka|jalankan|nyalakan|open|launch)\b/.test(text) && /\bg-?helper\b/.test(text)) {
    const res = await executeAgentTool({ name: "open_ghelper", args: {} });
    return {
      handled: true,
      message: res.outputForModel,
      toolActions: [res.action],
    };
  }
  if (
    /\b(buka|jalankan|nyalakan|aktif\w*|open|launch)\b/.test(text) &&
    /\b(ai\s*studio\s*cam\w*|ai\s*cam\w*|kamera\s*studio|studio\s*cam\w*)\b/.test(
      text,
    )
  ) {
    const res = await executeAgentTool({
      name: "open_ai_studio_camera",
      args: {},
    });
    return {
      handled: true,
      message: res.outputForModel,
      toolActions: [res.action],
    };
  }

  // 2. Direct Fan and/or Battery Mode Control
  const hasActionIntent =
    /\b(ganti|ubah|pindah\w*|set|atur|nyala\w*|kenceng\w*|kencang\w*|percepat\w*|cepet\w*|pelan\w*|lambat\w*|turun\w*|naik\w*|bikin|buat|jadikan|jadiin|pakai|pake|aktifkan|cas|charge|ngecas|mode)\b/.test(
      text,
    );
  if (!hasActionIntent) {
    return { handled: false };
  }

  const durationMinutes = extractInlineDurationMinutes(text);

  let targetFan: FanMode | null = null;
  if (/\b(kipas\w*|fan\w*)\b/.test(text)) {
    if (
      /\b(performance|kencang\w*|kenceng\w*|percepat\w*|cepet\w*|maksimal\w*|turbo|ngebut\w*|tinggi\w*|naik\w*|full\s*speed)\b/.test(
        text,
      )
    ) {
      targetFan = "performance";
    } else if (
      /\b(standard|standar|normal\w*|pelan\w*|lambat\w*|senyap|silent|kalem|rendah|turun\w*|tenang\w*|adem|biasa)\b/.test(
        text,
      )
    ) {
      targetFan = "standard";
    }
  }

  let targetBattery: BatteryMode | null = null;
  const mentionsBatteryContext =
    /\b(baterai|batre|batrai|battery|cas|charge|ngecas|balanced|lifespan|full\s*capacity)\b/.test(
      text,
    );
  if (mentionsBatteryContext) {
    if (
      /\b(full\s*capacity|mode\s*full|cas\s*(?:penuh|full)|charge\s*(?:penuh|full)|ngecas\s*(?:penuh|full)|penuh\s*dulu|baterai\s*(?:ke\s*)?full|100\s*%)\b/.test(
        text,
      )
    ) {
      targetBattery = "full";
    } else if (/\b(balanced|seimbang|80\s*%)\b/.test(text)) {
      targetBattery = "balanced";
    } else if (/\b(lifespan|maximum\s*lifespan|awet|60\s*%)\b/.test(text)) {
      targetBattery = "lifespan";
    }
  }

  if (!targetFan && !targetBattery) {
    return { handled: false };
  }

  const actions: ExecutedToolAction[] = [];
  const replies: string[] = [];

  if (targetFan) {
    const fanRes = await executeAgentTool({
      name: "set_fan_mode",
      args: { mode: targetFan, durationMinutes },
    });
    actions.push(fanRes.action);
    replies.push(
      fanRes.action.ok
        ? `- **Kipas:** diubah ke **${targetFan === "performance" ? "Performance" : "Standard"}** (${durationMinutes ?? 60} menit, setelah itu otomatis balik ke mode auto).`
        : `- **Kipas gagal diubah:** ${fanRes.action.summary}`,
    );
  }

  if (targetBattery) {
    const batRes = await executeAgentTool({
      name: "set_battery_mode",
      args: { mode: targetBattery, durationMinutes },
    });
    actions.push(batRes.action);
    const label =
      targetBattery === "full"
        ? "Full Capacity (100%)"
        : targetBattery === "lifespan"
          ? "Maximum Lifespan (60%)"
          : "Balanced (80%)";
    replies.push(
      batRes.action.ok
        ? `- **Baterai:** diubah ke **${label}** (${durationMinutes ?? 90} menit, setelah itu otomatis balik ke proteksi auto).`
        : `- **Baterai gagal diubah:** ${batRes.action.summary}`,
    );
  }

  const anyOk = actions.some((a) => a.ok);
  const footer = anyOk
    ? `\n\n_Kapan saja Anda tidak membutuhkannya lagi, cukup bilang **"balik otomatis"** dan Omni langsung mengambil alih otomatis sesuai kondisi laptop._`
    : `\n\n_Pastikan Omni dijalankan sebagai **Administrator** (klik kanan Omni Assistant.exe → Run as administrator) agar kontrol ASUS WMI diizinkan Windows._`;

  return {
    handled: true,
    message: `${anyOk ? "Siap! Sudah saya atur sesuai permintaan Anda:" : "Permintaan belum bisa diterapkan:"}\n${replies.join("\n")}${footer}`,
    toolActions: actions,
  };
}
