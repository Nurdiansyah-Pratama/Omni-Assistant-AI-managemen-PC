import type { VisionMode } from "../vision";
import {
  getPublicVisionSettings,
  getVisionSettings,
  updateProviderRuntimeState,
  type VisionProvider,
} from "../visionSettings";
import {
  isRecoverableModelError,
  PROVIDER_FALLBACK_MODELS,
  ProviderError,
  type AiProvider,
  type ChatProviderInput,
  type ChatProviderResult,
  type ProviderStatusCode,
  type ProviderTestResult,
  type StreamCallback,
} from "./base_provider";
import { logAiEvent, providerLabel } from "./ai_logger";
import { normalizeChatMessages } from "./prompt_builder";
import { requestOpenAIProvider, testOpenAIProvider } from "./openai_provider";
import {
  discoverGeminiModels,
  requestGeminiProvider,
  testGeminiProvider,
} from "./gemini_provider";
import {
  requestAnthropicProvider,
  testAnthropicProvider,
} from "./anthropic_provider";
import { requestGroqProvider, testGroqProvider } from "./groq_provider";
import {
  requestOpenRouterProvider,
  testOpenRouterProvider,
} from "./openrouter_provider";
import {
  requestHuggingFaceProvider,
  testHuggingFaceProvider,
} from "./huggingface_provider";
import {
  detectOllamaStatus,
  requestOllamaProvider,
  testOllamaProvider,
} from "./ollama_provider";
import {
  formatHardwareCareGuidesMarkdown,
  isHardwareCareQuestion,
} from "../laptop_care";
import {
  buildLiveContextSummary,
  executeAgentTool,
  extractToolCall,
  stripToolBlocks,
  tryHandleDirectChatSystemControl,
  tryHandleLocalSlashCommand,
  type ExecutedToolAction,
} from "./agent_tools";
import {
  createAndPrepareScheduledTask,
  formatRemainingTime,
  isDirectNaturalTaskCommand,
  parseNaturalTaskInstruction,
} from "../task_scheduler";

const CLOUD_FAST_FALLBACK_TIMEOUT_MS = 22_000;
const CLOUD_SOLO_TIMEOUT_MS = 45_000;
const OLLAMA_TIMEOUT_MS = 300_000;
const TEST_TIMEOUT_MS = 22_000;
const MAX_TOOL_STEPS = 2;

/**
 * On CPU-bound local Ollama models (e.g. qwen3:4b thinking), injecting tool definitions
 * on pure conceptual/tips Q&A makes the model spend hundreds of extra thinking tokens
 * debating tool calls. Only attach tools for Ollama when the prompt actually asks to
 * inspect or change PC state/settings/tasks/memory/clipboard/screen.
 */
function shouldAttachToolsForLocalOllama(userText: string): boolean {
  const t = userText.trim().toLowerCase();
  if (!t) return false;
  if (
    /^(tips|sebutkan|jelaskan|apa\s+itu|apa\s+bedanya|mengapa|kenapa|bagaimana\s+cara\s+(?:merawat|menjaga|membersihkan))\b/.test(
      t,
    ) &&
    !/\b(cek|periksa|lihat|ubah|ganti|atur|pindah|set|aktifkan|matikan|bersihkan\s+ram|ringankan|tutup|uninstall|jadwal|ingatkan|clipboard|layar|screenshot|catat|ingat)\b/.test(
      t,
    )
  ) {
    return false;
  }
  return /\b(cek|periksa|status|kondisi|suhu|ram|cpu|gpu|kipas|fan|baterai|batre|ssd|ubah|ganti|atur|pindah|set|aktifkan|matikan|otomatis|auto|profil|jadwal|ingatkan|alarm|timer|task\s*manager|proses|startup|pc\s*manager|aplikasi|uninstall|temp|sampah|clipboard|layar|screenshot|ingat|catatan|rawat|kesehatan|skor)\b/.test(
    t,
  );
}

const providerCooldowns: Partial<
  Record<AiProvider, { until: number; status: ProviderStatusCode; reason: string }>
> = {};

export function clearProviderCooldown(provider?: AiProvider) {
  if (!provider) {
    delete providerCooldowns.openai;
    delete providerCooldowns.gemini;
    delete providerCooldowns.anthropic;
    delete providerCooldowns.groq;
    delete providerCooldowns.openrouter;
    delete providerCooldowns.huggingface;
    delete providerCooldowns.ollama;
    return;
  }
  delete providerCooldowns[provider];
}

function markProviderCooldown(
  provider: AiProvider,
  status: ProviderStatusCode,
  reason: string,
) {
  // Never place Ollama on long cooldown since it's the local offline safety net
  if (provider === "ollama") return;
  const durationMs =
    status === "invalid_api_key"
      ? 30 * 60_000
      : status === "quota_exceeded"
        ? 10 * 60_000
        : status === "timeout" || status === "request_failed"
          ? 2 * 60_000
          : 0;
  if (durationMs > 0) {
    providerCooldowns[provider] = {
      until: Date.now() + durationMs,
      status,
      reason,
    };
  }
}

function getActiveCooldown(provider: AiProvider) {
  const entry = providerCooldowns[provider];
  if (!entry) return null;
  if (Date.now() >= entry.until) {
    delete providerCooldowns[provider];
    return null;
  }
  return entry;
}

export interface AiChatRequest {
  messages: unknown;
  mode?: VisionMode;
  focus?: string;
  requiresVision?: boolean;
  disableContext?: boolean;
  disableTools?: boolean;
}

export type AiStreamEvent =
  | { type: "delta"; delta: string }
  | { type: "tool"; action: ExecutedToolAction }
  | { type: "status"; status: string };

export type AiChatResponse =
  | {
      ok: true;
      message: string;
      provider: AiProvider | "local";
      model: string;
      latencyMs: number;
      fallbackUsed: boolean;
      toolActions?: ExecutedToolAction[];
    }
  | {
      ok: false;
      error: {
        code:
          | "missing_api_key"
          | "invalid_messages"
          | "request_failed"
          | "aborted"
          | ProviderStatusCode;
        message: string;
      };
    };

function withTimeout(ms: number, externalSignal?: AbortSignal) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), ms);
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }
  return {
    controller,
    cleanup: () => {
      clearTimeout(timeout);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    },
  };
}

function providerIsConfigured(
  provider: AiProvider,
  settings = getVisionSettings(),
) {
  if (provider === "openai") return Boolean(settings.openaiApiKey);
  if (provider === "gemini") return Boolean(settings.geminiApiKey);
  if (provider === "anthropic") return Boolean(settings.anthropicApiKey);
  if (provider === "groq") return Boolean(settings.groqApiKey);
  if (provider === "openrouter") return Boolean(settings.openRouterApiKey);
  if (provider === "huggingface") return Boolean(settings.huggingFaceApiKey);
  if (provider === "ollama") {
    return settings.ollamaEnabled || settings.provider === "ollama";
  }
  return false;
}

function providerModel(provider: AiProvider, settings = getVisionSettings()) {
  if (provider === "openai") return settings.openaiModel;
  if (provider === "gemini") return settings.geminiModel;
  if (provider === "anthropic") return settings.anthropicModel;
  if (provider === "groq") return settings.groqModel;
  if (provider === "openrouter") return settings.openRouterModel;
  if (provider === "ollama") return settings.ollamaModel;
  return settings.huggingFaceModel;
}

function providerKey(provider: AiProvider, settings = getVisionSettings()) {
  if (provider === "openai") return settings.openaiApiKey ?? "";
  if (provider === "gemini") return settings.geminiApiKey ?? "";
  if (provider === "anthropic") return settings.anthropicApiKey ?? "";
  if (provider === "groq") return settings.groqApiKey ?? "";
  if (provider === "openrouter") return settings.openRouterApiKey ?? "";
  if (provider === "huggingface") return settings.huggingFaceApiKey ?? "";
  return "ollama-local";
}

function providerOrder(input: {
  selected: VisionProvider;
  mode: VisionMode;
  requiresVision?: boolean;
}): AiProvider[] {
  if (input.selected !== "auto") return [input.selected];

  if (input.requiresVision) {
    return ["gemini", "openai", "anthropic", "ollama"];
  }
  if (input.mode === "coding") {
    return [
      "anthropic",
      "openai",
      "gemini",
      "groq",
      "openrouter",
      "huggingface",
      "ollama",
    ];
  }
  if (input.mode === "design") {
    return [
      "gemini",
      "anthropic",
      "openai",
      "openrouter",
      "groq",
      "huggingface",
      "ollama",
    ];
  }
  return [
    "gemini",
    "groq",
    "openrouter",
    "openai",
    "anthropic",
    "huggingface",
    "ollama",
  ];
}

async function runProviderWithModelRecovery(
  provider: AiProvider,
  input: ChatProviderInput,
  onDelta?: StreamCallback,
): Promise<ChatProviderResult> {
  try {
    return await runProvider(provider, input, onDelta);
  } catch (error) {
    const mapped = mapError(error, false);
    if (!isRecoverableModelError(mapped) || provider === "ollama") {
      throw error;
    }

    const discovered =
      provider === "gemini"
        ? await discoverGeminiModels({
            apiKey: input.apiKey,
            signal: input.signal,
          })
        : [];
    // Prefer curated stable fallbacks first (e.g. gemini-2.5-flash-lite when gemini-2.5-flash hits 503 high demand!)
    const fallbackList = Array.from(
      new Set([...PROVIDER_FALLBACK_MODELS[provider], ...discovered]),
    ).filter((m) => m.toLowerCase() !== input.model.toLowerCase());

    let lastErr: unknown = error;
    for (const candidateModel of fallbackList.slice(0, 3)) {
      try {
        const res = await runProvider(
          provider,
          { ...input, model: candidateModel },
          onDelta,
        );
        updateProviderRuntimeState(provider, { resolvedModel: candidateModel });
        return res;
      } catch (retryErr) {
        lastErr = retryErr;
        const retryMapped = mapError(retryErr, false);
        if (!isRecoverableModelError(retryMapped)) {
          throw retryErr;
        }
      }
    }
    throw lastErr;
  }
}

function mapError(error: unknown, externalAborted?: boolean) {
  if (externalAborted) {
    return new ProviderError("request_failed", "Generasi dihentikan oleh pengguna.");
  }
  if (error instanceof ProviderError) return error;
  if (error instanceof Error && error.name === "AbortError") {
    return new ProviderError("timeout", "Timeout");
  }
  if (error instanceof Error) {
    return new ProviderError("request_failed", error.message);
  }
  return new ProviderError("request_failed", "Request provider gagal.");
}

async function runProvider(
  provider: AiProvider,
  input: ChatProviderInput,
  onDelta?: StreamCallback,
): Promise<ChatProviderResult> {
  if (provider === "openai") return requestOpenAIProvider(input, onDelta);
  if (provider === "gemini") return requestGeminiProvider(input, onDelta);
  if (provider === "anthropic") return requestAnthropicProvider(input, onDelta);
  if (provider === "groq") return requestGroqProvider(input, onDelta);
  if (provider === "openrouter") return requestOpenRouterProvider(input, onDelta);
  if (provider === "ollama") return requestOllamaProvider(input, onDelta);
  return requestHuggingFaceProvider(input, onDelta);
}

/**
 * Buffers only the initial prefix when tools are enabled so `<omni_tool>` calls
 * don't flash raw XML to the chat UI, while normal replies stream immediately.
 */
function createToolSafeStreamer(
  enableTools: boolean,
  onEvent?: (event: AiStreamEvent) => void,
) {
  if (!onEvent) {
    return {
      onDelta: undefined as StreamCallback | undefined,
      flush: () => {},
    };
  }

  if (!enableTools) {
    return {
      onDelta: (delta: string) => onEvent({ type: "delta", delta }),
      flush: () => {},
    };
  }

  let decided = false;
  let suppress = false;
  let pending = "";
  const TARGET = "<omni_tool>";

  const onDelta: StreamCallback = (delta) => {
    if (decided) {
      if (!suppress) onEvent({ type: "delta", delta });
      return;
    }

    pending += delta;
    const trimmed = pending.trimStart();

    if (trimmed.length === 0) return;

    // Still potentially matching "<omni_tool>" prefix?
    if (
      trimmed.length < TARGET.length &&
      TARGET.startsWith(trimmed.toLowerCase())
    ) {
      return;
    }

    decided = true;
    if (trimmed.toLowerCase().startsWith(TARGET)) {
      suppress = true;
    } else {
      suppress = false;
      onEvent({ type: "delta", delta: pending });
      pending = "";
    }
  };

  const flush = () => {
    if (!decided && pending) {
      const trimmed = pending.trimStart();
      if (!trimmed.toLowerCase().startsWith(TARGET)) {
        onEvent({ type: "delta", delta: pending });
      }
      pending = "";
      decided = true;
    }
  };

  return { onDelta, flush };
}

export async function requestAiChat(
  request: AiChatRequest,
  options?: {
    onEvent?: (event: AiStreamEvent) => void;
    signal?: AbortSignal;
  },
): Promise<AiChatResponse> {
  const startedAll = Date.now();
  const messages = normalizeChatMessages(request.messages);
  const mode = request.mode ?? "general";

  if (!messages.length || messages[messages.length - 1]?.role !== "user") {
    return {
      ok: false,
      error: {
        code: "invalid_messages",
        message: "Pesan chat tidak valid atau kosong.",
      },
    };
  }

  // 1. Check instant local slash commands (/status, /ram, /remember, /notes, /clipboard, /screen, /help)
  const latestUserText = messages[messages.length - 1].content;
  const slashResult = await tryHandleLocalSlashCommand(latestUserText);
  if (slashResult.handled && slashResult.message) {
    if (slashResult.toolActions) {
      for (const action of slashResult.toolActions) {
        options?.onEvent?.({ type: "tool", action });
      }
    }
    options?.onEvent?.({ type: "delta", delta: slashResult.message });
    return {
      ok: true,
      message: slashResult.message,
      provider: "local",
      model: "omni-local",
      latencyMs: Date.now() - startedAll,
      fallbackUsed: false,
      toolActions: slashResult.toolActions,
    };
  }

  // 1b. Handle direct unambiguous local PC scheduling commands deterministically
  // (e.g. "Kalau baterai 100%, biarkan dulu 1 jam lalu ganti ke balanced mode")
  // so they work in <5ms even if an external cloud AI model is slow, offline, or out of quota.
  if (isDirectNaturalTaskCommand(latestUserText)) {
    const parsedDirectTask = parseNaturalTaskInstruction(latestUserText);
    if (parsedDirectTask) {
      const prepared = await createAndPrepareScheduledTask(parsedDirectTask);
      const created = prepared.task;
      const rem =
        created.status === "waiting_delay"
          ? ` (${formatRemainingTime(created.executeAt)})`
          : "";
      const action: ExecutedToolAction = {
        tool: "create_scheduled_task",
        summary:
          created.status === "completed"
            ? `Langsung dieksekusi: ${created.lastResult ?? created.title}`
            : created.status === "failed"
              ? `Gagal eksekusi: ${created.lastResult ?? created.title}`
              : `Jadwal aktif: ${created.title}`,
        ok: created.status !== "failed",
      };
      const statusText =
        created.status === "completed"
          ? `✅ Langsung dijalankan (${created.lastResult ?? "Selesai"})`
          : created.status === "failed"
            ? `⚠️ ${created.lastResult ?? "Eksekusi gagal — pastikan Omni berjalan sebagai Administrator"}`
            : created.status === "waiting_delay"
              ? `⏳ Menunggu countdown${rem}`
              : "👀 Memantau kondisi secara real-time";
      const extraLines: string[] = [];
      if (prepared.currentBatteryPercent !== null) {
        extraLines.push(`- **Baterai saat ini:** ${prepared.currentBatteryPercent}%`);
      }
      if (prepared.switchedToFullForCharging) {
        extraLines.push(
          `- **Persiapan pengisian:** Mode cas dinaikkan sementara ke **Full Capacity (100%)** dan proteksi beban berat ditahan dulu sampai mencapai **${created.threshold ?? 100}%**.`,
        );
      } else if (
        created.triggerType === "battery_gte" &&
        (created.threshold ?? 100) > 80 &&
        created.status === "watching"
      ) {
        extraLines.push(
          `- **Proteksi jadwal:** Otomatisasi beban berat/profil ditahan dulu agar tidak memotong baterai ke 80% sebelum mencapai **${created.threshold ?? 100}%**.`,
        );
      }
      if (prepared.fullSwitchWarning) {
        extraLines.push(`- **Catatan:** ${prepared.fullSwitchWarning}`);
      }
      const reply = [
        created.status === "completed"
          ? `Siap! Kondisi sudah terpenuhi dan langsung saya jalankan:`
          : created.status === "failed"
            ? `Aturan dibuat, tetapi eksekusi langsung gagal:`
            : `Siap! Perintah otomatis sudah saya aktifkan:`,
        `- **Aturan:** ${created.title}`,
        `- **Status:** ${statusText}`,
        ...extraLines,
        `- **Mode:** ${created.repeat ? "Berulang" : "Sekali jalan"}`,
        `- **ID:** \`${created.id}\``,
        "",
        `_Ketik \`/tasks\` untuk melihat status/sisa waktu, atau \`/cancel ${created.id}\` untuk membatalkan._`,
      ].join("\n");
      options?.onEvent?.({ type: "tool", action });
      options?.onEvent?.({ type: "delta", delta: reply });
      return {
        ok: true,
        message: reply,
        provider: "local",
        model: "omni-scheduler",
        latencyMs: Date.now() - startedAll,
        fallbackUsed: false,
        toolActions: [action],
      };
    }
  }

  // 1c. Handle direct natural system control commands in chat
  // (e.g. "ubah kipas ke performance 30 menit", "cas full dulu", "balik otomatis")
  // so users can control fan/battery freely via chat anytime (online or offline).
  const directControl = await tryHandleDirectChatSystemControl(latestUserText);
  if (directControl.handled && directControl.message) {
    if (directControl.toolActions) {
      for (const action of directControl.toolActions) {
        options?.onEvent?.({ type: "tool", action });
      }
    }
    options?.onEvent?.({ type: "delta", delta: directControl.message });
    return {
      ok: true,
      message: directControl.message,
      provider: "local",
      model: "omni-control",
      latencyMs: Date.now() - startedAll,
      fallbackUsed: false,
      toolActions: directControl.toolActions,
    };
  }

  const settings = getVisionSettings();
  const publicSettings = getPublicVisionSettings();
  const baseCandidates = providerOrder({
    selected: settings.provider,
    mode,
    requiresVision: request.requiresVision,
  }).filter((provider) => providerIsConfigured(provider, settings));

  // Hybrid auto-fallback: in "auto" mode, ALWAYS include Ollama Lokal as fallback
  // whenever Ollama is installed with models on this laptop.
  let hasLocalOllama = baseCandidates.includes("ollama");
  if (settings.provider === "auto" && !hasLocalOllama) {
    const localOllama = await detectOllamaStatus(settings.ollamaBaseUrl).catch(
      () => null,
    );
    if (localOllama && localOllama.installed && localOllama.models.length > 0) {
      baseCandidates.push("ollama");
      hasLocalOllama = true;
    }
  }

  // Smart Auto ordering:
  // 1) Healthy "connected" cloud providers first
  // 2) Healthy untested cloud providers second
  // 3) Ollama Lokal (reliable offline fallback when quota/key fails)
  // 4) Cooled-down / previously invalid or quota-exhausted cloud providers only if no Ollama
  let candidates = baseCandidates;
  if (settings.provider === "auto") {
    const cloudHealthyConnected: AiProvider[] = [];
    const cloudHealthyOther: AiProvider[] = [];
    const cloudCooledDown: AiProvider[] = [];
    let includeOllama = false;

    for (const p of baseCandidates) {
      if (p === "ollama") {
        includeOllama = true;
        continue;
      }
      const cooldown = getActiveCooldown(p);
      const savedStatus = publicSettings.providerStatus[p]?.status;
      if (cooldown) {
        cloudCooledDown.push(p);
      } else if (savedStatus === "connected") {
        cloudHealthyConnected.push(p);
      } else if (
        savedStatus === "invalid_api_key" ||
        savedStatus === "quota_exceeded"
      ) {
        cloudCooledDown.push(p);
      } else {
        cloudHealthyOther.push(p);
      }
    }

    candidates = [
      ...cloudHealthyConnected,
      ...cloudHealthyOther,
      ...(includeOllama ? (["ollama"] as AiProvider[]) : []),
      // Only retry cooled-down/invalid cloud providers when Ollama offline safety net isn't available
      ...(!includeOllama ? cloudCooledDown : []),
    ];
  }

  logAiEvent("chat_request", {
    provider: settings.provider,
    mode,
    candidates,
    requiresVision: Boolean(request.requiresVision),
  });

  if (!candidates.length) {
    // Even without an AI API key, understand natural Indonesian task scheduling commands!
    const parsedOfflineTask = parseNaturalTaskInstruction(latestUserText);
    if (parsedOfflineTask) {
      const prepared = await createAndPrepareScheduledTask(parsedOfflineTask);
      const created = prepared.task;
      const rem =
        created.status === "waiting_delay"
          ? ` (${formatRemainingTime(created.executeAt)})`
          : "";
      const action: ExecutedToolAction = {
        tool: "create_scheduled_task",
        summary:
          created.status === "completed"
            ? `Langsung dieksekusi: ${created.lastResult ?? created.title}`
            : `Jadwal aktif: ${created.title}`,
        ok: created.status !== "failed",
      };
      const reply = `Siap! Perintah otomatis sudah saya aktifkan secara lokal:\n- **Aturan:** ${created.title}\n- **Status:** ${created.status === "completed" ? `✅ ${created.lastResult ?? "Selesai"}` : created.status === "failed" ? `⚠️ ${created.lastResult ?? "Gagal"}` : created.status === "waiting_delay" ? `⏳ Menunggu countdown${rem}` : "👀 Memantau kondisi"}${prepared.currentBatteryPercent !== null ? `\n- **Baterai saat ini:** ${prepared.currentBatteryPercent}%` : ""}\n- **Mode:** ${created.repeat ? "Berulang" : "Sekali jalan"}\n- **ID:** \`${created.id}\`\n\n_Tips: Ketik \`/tasks\` untuk cek status atau \`/cancel ${created.id}\` untuk membatalkan._`;
      options?.onEvent?.({ type: "tool", action });
      options?.onEvent?.({ type: "delta", delta: reply });
      return {
        ok: true,
        message: reply,
        provider: "local",
        model: "omni-local",
        latencyMs: Date.now() - startedAll,
        fallbackUsed: false,
        toolActions: [action],
      };
    }

    // Also answer hardware care questions (fan cleaning, thermal paste/pad, battery/SSD care) offline!
    if (isHardwareCareQuestion(latestUserText)) {
      const guideReply = formatHardwareCareGuidesMarkdown(latestUserText);
      options?.onEvent?.({ type: "delta", delta: guideReply });
      return {
        ok: true,
        message: guideReply,
        provider: "local",
        model: "omni-care-guide",
        latencyMs: Date.now() - startedAll,
        fallbackUsed: false,
      };
    }

    return {
      ok: false,
      error: {
        code: "missing_api_key",
        message:
          "AI Offline - Provider belum dikonfigurasi. Buka tombol **AI** untuk menambahkan OpenAI, Gemini, Claude, HuggingFace, atau jalankan **Ollama Lokal**. (Tips: ketik `/status`, `/rawat`, `/tips`, `/auto ...`, atau `/help` untuk perintah lokal offline!)",
      },
    };
  }

  // 2. Build live desktop context & persistent user notes if enabled
  let liveContextSummary: string | undefined;
  let memoryNotes: string[] | undefined;
  if (settings.contextAwareChat && !request.disableContext) {
    const ctx = await buildLiveContextSummary();
    liveContextSummary = ctx.contextSummary;
    memoryNotes = ctx.memoryNotes;
  }

  const toolsAllowed = Boolean(settings.agenticToolsEnabled && !request.disableTools);
  let lastError: ProviderError | null = null;
  let failedProviderNote: string | null = null;

  for (const [index, provider] of candidates.entries()) {
    const apiKey = providerKey(provider, settings);
    if (!apiKey && provider !== "ollama") continue;

    const model = providerModel(provider, settings);
    const hasMoreFallbacks = index < candidates.length - 1;
    const timeoutMs =
      provider === "ollama"
        ? OLLAMA_TIMEOUT_MS
        : hasMoreFallbacks
          ? CLOUD_FAST_FALLBACK_TIMEOUT_MS
          : CLOUD_SOLO_TIMEOUT_MS;
    const { controller, cleanup } = withTimeout(timeoutMs, options?.signal);

    if (index > 0 && failedProviderNote) {
      options?.onEvent?.({
        type: "status",
        status: `${failedProviderNote} → beralih otomatis ke ${providerLabel(provider)}...`,
      });
    }

    try {
      logAiEvent("provider_selected", { provider, model });
      if (provider === "ollama") {
        options?.onEvent?.({
          type: "status",
          status: `Ollama Lokal (${model}) sedang memproses...`,
        });
      }

      const conversation = [...messages];
      const executedTools: ExecutedToolAction[] = [];
      let finalResult: ChatProviderResult | null = null;

      const localToolsRelevant =
        provider !== "ollama" || shouldAttachToolsForLocalOllama(latestUserText);

      for (let step = 0; step <= MAX_TOOL_STEPS; step++) {
        const allowToolThisTurn =
          toolsAllowed && localToolsRelevant && step < MAX_TOOL_STEPS;
        const streamer = createToolSafeStreamer(
          allowToolThisTurn,
          options?.onEvent,
        );

        const result = await runProviderWithModelRecovery(
          provider,
          {
            apiKey,
            model,
            baseUrl: provider === "ollama" ? settings.ollamaBaseUrl : undefined,
            messages: conversation,
            mode,
            focus: request.focus,
            liveContextSummary,
            memoryNotes,
            enableTools: allowToolThisTurn,
            onStatus: (statusText) =>
              options?.onEvent?.({ type: "status", status: statusText }),
            signal: controller.signal,
          },
          streamer.onDelta,
        );

        streamer.flush();

        const toolCall = allowToolThisTurn ? extractToolCall(result.message) : null;
        if (!toolCall) {
          finalResult = {
            ...result,
            message: stripToolBlocks(result.message) || result.message,
          };
          break;
        }

        options?.onEvent?.({
          type: "status",
          status: `Menjalankan ${toolCall.name}...`,
        });

        const toolOutcome = await executeAgentTool(toolCall);
        executedTools.push(toolOutcome.action);
        options?.onEvent?.({ type: "tool", action: toolOutcome.action });

        conversation.push({
          role: "assistant",
          content: result.message,
        });
        conversation.push({
          role: "user",
          content: `[HASIL TOOL ${toolCall.name}]\n${toolOutcome.outputForModel}\n\nSekarang berikan jawaban akhir yang ramah, jelas, dan akurat dalam Bahasa Indonesia berdasarkan hasil tool di atas. Jangan panggil tool lagi kecuali benar-benar diperlukan.`,
        });
      }

      if (!finalResult) {
        throw new ProviderError("request_failed", "AI tidak menghasilkan jawaban akhir.");
      }

      // Mark provider as healthy & Connected in persistent settings!
      clearProviderCooldown(provider);
      updateProviderRuntimeState(provider, {
        status: {
          status: "connected",
          message: `${providerLabel(provider)} Connected`,
          latencyMs: finalResult.latencyMs,
          testedAt: new Date().toISOString(),
        },
        resolvedModel: finalResult.model,
      });

      if (index > 0) {
        logAiEvent("fallback_used", {
          provider,
          model: finalResult.model,
          previousError: lastError?.status,
        });
      }

      const fallbackHeader =
        index > 0
          ? `_[Fallback otomatis${failedProviderNote ? ` (${failedProviderNote})` : ""} → **${providerLabel(provider)}** \`${finalResult.model}\`]_\n\n`
          : "";

      return {
        ok: true,
        message: `${fallbackHeader}${finalResult.message}`,
        provider,
        model: finalResult.model,
        latencyMs: Date.now() - startedAll,
        fallbackUsed: index > 0,
        toolActions: executedTools.length > 0 ? executedTools : undefined,
      };
    } catch (error) {
      if (options?.signal?.aborted) {
        return {
          ok: false,
          error: {
            code: "aborted",
            message: "Generasi dihentikan.",
          },
        };
      }
      lastError = mapError(error, false);
      markProviderCooldown(provider, lastError.status, lastError.message);
      updateProviderRuntimeState(provider, {
        status: {
          status:
            lastError.status === "missing_api_key"
              ? "offline"
              : lastError.status,
          message: lastError.message,
          latencyMs: null,
          testedAt: new Date().toISOString(),
        },
      });
      failedProviderNote = `${providerLabel(provider)}: ${lastError.message}`;
      logAiEvent("api_error", {
        provider,
        model,
        status: lastError.status,
        message: lastError.message,
      });
    } finally {
      cleanup();
    }
  }

  if (isHardwareCareQuestion(latestUserText)) {
    const guideReply = `${formatHardwareCareGuidesMarkdown(latestUserText)}\n\n_(Dijawab dari panduan perawatan lokal Omni karena provider AI sedang offline.)_`;
    options?.onEvent?.({ type: "delta", delta: guideReply });
    return {
      ok: true,
      message: guideReply,
      provider: "local",
      model: "omni-care-guide",
      latencyMs: Date.now() - startedAll,
      fallbackUsed: true,
    };
  }

  return {
    ok: false,
    error: {
      code: lastError?.status ?? "request_failed",
      message: lastError?.message ?? "Semua provider gagal dipakai.",
    },
  };
}

export async function testProvider(
  provider: AiProvider,
): Promise<ProviderTestResult> {
  const settings = getVisionSettings();
  const apiKey = providerKey(provider, settings);
  const model = providerModel(provider, settings);
  const startedAt = Date.now();

  if (!apiKey && provider !== "ollama") {
    return {
      provider,
      ok: false,
      status: "missing_api_key",
      message: "AI Offline - Provider belum dikonfigurasi.",
      latencyMs: null,
      testedAt: new Date().toISOString(),
    };
  }

  const { controller, cleanup } = withTimeout(
    provider === "ollama" ? 25_000 : TEST_TIMEOUT_MS,
  );

  const runSingleTest = async (testModel: string) => {
    if (provider === "openai") {
      return testOpenAIProvider({
        apiKey,
        model: testModel,
        signal: controller.signal,
      });
    }
    if (provider === "gemini") {
      return testGeminiProvider({
        apiKey,
        model: testModel,
        signal: controller.signal,
      });
    }
    if (provider === "anthropic") {
      return testAnthropicProvider({
        apiKey,
        model: testModel,
        signal: controller.signal,
      });
    }
    if (provider === "groq") {
      return testGroqProvider({
        apiKey,
        model: testModel,
        signal: controller.signal,
      });
    }
    if (provider === "openrouter") {
      return testOpenRouterProvider({
        apiKey,
        model: testModel,
        signal: controller.signal,
      });
    }
    if (provider === "ollama") {
      return testOllamaProvider({
        baseUrl: settings.ollamaBaseUrl,
        model: testModel,
        signal: controller.signal,
      });
    }
    return testHuggingFaceProvider({
      apiKey,
      model: testModel,
      signal: controller.signal,
    });
  };

  try {
    let resolvedModel = model;
    try {
      const res = await runSingleTest(model);
      if (res?.model) resolvedModel = res.model;
    } catch (firstErr) {
      const firstMapped = mapError(firstErr);
      if (!isRecoverableModelError(firstMapped) || provider === "ollama") {
        throw firstErr;
      }

      // Auto-discover & retry with working production models so valid API keys become Connected
      // even when the primary model is unavailable OR experiencing temporary 503 high demand!
      const discovered =
        provider === "gemini"
          ? await discoverGeminiModels({ apiKey, signal: controller.signal })
          : [];
      const candidatesToTry = Array.from(
        new Set([...PROVIDER_FALLBACK_MODELS[provider], ...discovered]),
      ).filter((m) => m.toLowerCase() !== model.toLowerCase());

      let recovered = false;
      let retryErr: unknown = firstErr;
      for (const fallbackModel of candidatesToTry.slice(0, 3)) {
        try {
          const res = await runSingleTest(fallbackModel);
          resolvedModel = res?.model || fallbackModel;
          recovered = true;
          break;
        } catch (err) {
          retryErr = err;
          const mappedRetry = mapError(err);
          if (!isRecoverableModelError(mappedRetry)) {
            throw err;
          }
        }
      }
      if (!recovered) throw retryErr;
    }

    const latencyMs = Date.now() - startedAt;
    clearProviderCooldown(provider);
    logAiEvent("api_test", {
      provider,
      model: resolvedModel,
      status: "connected",
      latencyMs,
    });

    const autoSwitched =
      resolvedModel.toLowerCase() !== model.toLowerCase()
        ? ` (auto-pilih model: ${resolvedModel})`
        : "";

    return {
      provider,
      ok: true,
      status: "connected",
      message: `${providerLabel(provider)} Connected${autoSwitched}`,
      latencyMs,
      testedAt: new Date().toISOString(),
      resolvedModel,
    };
  } catch (error) {
    const mapped = mapError(error);
    const latencyMs = Date.now() - startedAt;
    logAiEvent("api_test", {
      provider,
      model,
      status: mapped.status,
      latencyMs,
    });

    return {
      provider,
      ok: false,
      status: mapped.status,
      message: mapped.message,
      latencyMs,
      testedAt: new Date().toISOString(),
    };
  } finally {
    cleanup();
  }
}
