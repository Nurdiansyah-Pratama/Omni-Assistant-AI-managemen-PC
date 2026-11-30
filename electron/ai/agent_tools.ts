import { clipboard, desktopCapturer, screen } from "electron";
import { getDashboardSnapshot, setDashboardManualProfile } from "../dashboard_ui";
import {
  addDecision,
  addUserNote,
  getMemoryInsights,
  getUserNotes,
} from "../memory_manager";
import { checkAction, markActionResult } from "../safety_guard";
import {
  freeUpMemory,
  getSystemStatus,
  setBatteryMode,
  setFanMode,
  type BatteryMode,
  type FanMode,
} from "../systemControl";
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

export async function buildLiveContextSummary(): Promise<{
  contextSummary: string;
  memoryNotes: string[];
}> {
  const notes = getUserNotes()
    .slice(-10)
    .map((item) => item.note);

  try {
    const [snapshot, status] = await Promise.all([
      getDashboardSnapshot().catch(() => null),
      getSystemStatus().catch(() => null),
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
      lines.push(
        `Daya: ${status.onBattery ? "Baterai" : "Adaptor AC"} | Fan: ${status.fanMode} | Battery mode: ${status.batteryMode}`,
      );
      if (status.topMemoryProcesses.length > 0) {
        const top = status.topMemoryProcesses
          .slice(0, 3)
          .map((p) => `${p.name} (${p.memoryMb} MB)`)
          .join(", ");
        lines.push(`Proses RAM terbesar: ${top}`);
      }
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
  const match = text.match(/<omni_tool>\s*([\s\S]*?)\s*<\/omni_tool>/i);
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
  return text.replace(/<omni_tool>[\s\S]*?<\/omni_tool>/gi, "").trim();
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
        const report = [
          `CPU Temp: ${status.temperatureCelsius !== null ? `${status.temperatureCelsius} C (${status.temperatureSource})` : "tidak terbaca"}`,
          `CPU Load: ${status.cpuLoadPercent !== null ? `${status.cpuLoadPercent}%` : "tidak terbaca"}`,
          `GPU: ${status.gpuName ?? "tidak terdeteksi"} (load: ${status.gpuLoadPercent ?? "?"}%, temp: ${status.gpuTemperatureCelsius ?? "tidak diekspos"})`,
          `RAM: ${status.memoryUsedPercent}% terpakai (tersedia ${status.memoryAvailableMb} MB)`,
          `Fan: ${status.fanMode} (${status.fanRpm ? `${status.fanRpm} RPM` : status.fanSource})`,
          `Battery: ${status.onBattery ? "Baterai" : "Adaptor AC"}, mode ${status.batteryMode}`,
          `SSD Samsung: ${status.samsungMagician.driveName ?? "tidak terdeteksi"}, mode ${status.samsungMagician.currentMode ?? "tidak diketahui"}`,
          `Top RAM: ${top || "tidak tersedia"}`,
        ].join("\n");

        return {
          action: {
            tool,
            summary: `Membaca status PC (RAM ${status.memoryUsedPercent}%, CPU ${status.temperatureCelsius ?? "-"} C)`,
            ok: true,
          },
          outputForModel: report,
        };
      }

      case "free_memory_safe": {
        const safety = checkAction({
          action: "agent:freeMemorySafe",
          risk: "medium",
          cooldownSeconds: 30,
        });
        if (safety.status !== "allowed") {
          return {
            action: {
              tool,
              summary: `Cleanup RAM dilewati: ${safety.reason}`,
              ok: false,
            },
            outputForModel: `Aksi free_memory_safe tidak dijalankan karena safety guard: ${safety.reason}. Informasikan ke user bahwa Dry-run/Pause di tab Dash mungkin masih aktif.`,
          };
        }
        const res = await freeUpMemory();
        markActionResult("agent:freeMemorySafe", "success", res.message);
        addDecision(`Agent chat cleanup RAM: ${res.message}`);
        return {
          action: {
            tool,
            summary: res.message,
            ok: true,
          },
          outputForModel: res.message,
        };
      }

      case "set_fan_mode": {
        const rawMode = String(call.args.mode ?? "").toLowerCase();
        const mode: FanMode = rawMode === "performance" ? "performance" : "standard";
        const safety = checkAction({
          action: `agent:setFanMode:${mode}`,
          risk: "low",
          cooldownSeconds: 20,
        });
        if (safety.status !== "allowed") {
          return {
            action: {
              tool,
              summary: `Ubah fan ke ${mode} dilewati: ${safety.reason}`,
              ok: false,
            },
            outputForModel: `Perubahan fan ditahan oleh safety guard (${safety.reason}). Beri tahu user agar mematikan Dry-run di Dash jika ingin Omni mengubah hardware langsung.`,
          };
        }
        await setFanMode(mode);
        markActionResult(`agent:setFanMode:${mode}`, "success", `Fan diubah ke ${mode}`);
        addDecision(`Agent chat mengubah fan ke ${mode}`);
        return {
          action: {
            tool,
            summary: `Mode kipas diubah ke ${mode}`,
            ok: true,
          },
          outputForModel: `Mode kipas berhasil diminta berubah ke ${mode}.`,
        };
      }

      case "set_battery_mode": {
        const rawMode = String(call.args.mode ?? "").toLowerCase();
        const mode: BatteryMode =
          rawMode === "full" || rawMode === "lifespan" ? rawMode : "balanced";
        const safety = checkAction({
          action: `agent:setBatteryMode:${mode}`,
          risk: "low",
          cooldownSeconds: 20,
        });
        if (safety.status !== "allowed") {
          return {
            action: {
              tool,
              summary: `Ubah battery mode ke ${mode} dilewati: ${safety.reason}`,
              ok: false,
            },
            outputForModel: `Perubahan battery mode ditahan oleh safety guard (${safety.reason}).`,
          };
        }
        await setBatteryMode(mode);
        markActionResult(`agent:setBatteryMode:${mode}`, "success", `Battery mode -> ${mode}`);
        return {
          action: {
            tool,
            summary: `Battery Health Charging diubah ke ${mode}`,
            ok: true,
          },
          outputForModel: `Battery mode diubah ke ${mode}.`,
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
 * Instant offline-capable slash commands so core desktop utilities work even
 * without an API key or with zero token latency.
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
        "- `/status` — Cek suhu CPU, RAM, GPU, kipas, baterai & top proses (offline)",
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
