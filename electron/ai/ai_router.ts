import type { VisionMode } from "../vision";
import { getVisionSettings, type VisionProvider } from "../visionSettings";
import {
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
import { requestGeminiProvider, testGeminiProvider } from "./gemini_provider";
import {
  requestAnthropicProvider,
  testAnthropicProvider,
} from "./anthropic_provider";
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
  createScheduledTask,
  formatRemainingTime,
  isDirectNaturalTaskCommand,
  parseNaturalTaskInstruction,
} from "../task_scheduler";

const REQUEST_TIMEOUT_MS = 60_000;
const TEST_TIMEOUT_MS = 15_000;
const MAX_TOOL_STEPS = 2;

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
  if (provider === "ollama") return settings.ollamaModel;
  return settings.huggingFaceModel;
}

function providerKey(provider: AiProvider, settings = getVisionSettings()) {
  if (provider === "openai") return settings.openaiApiKey ?? "";
  if (provider === "gemini") return settings.geminiApiKey ?? "";
  if (provider === "anthropic") return settings.anthropicApiKey ?? "";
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
    return ["openai", "gemini", "anthropic", "ollama"];
  }
  if (input.mode === "coding") {
    return ["anthropic", "openai", "gemini", "huggingface", "ollama"];
  }
  if (input.mode === "design") {
    return ["gemini", "anthropic", "openai", "ollama", "huggingface"];
  }
  return ["openai", "gemini", "anthropic", "ollama", "huggingface"];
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
      const created = createScheduledTask(parsedDirectTask);
      const rem =
        created.status === "waiting_delay"
          ? ` (${formatRemainingTime(created.executeAt)})`
          : "";
      const action: ExecutedToolAction = {
        tool: "create_scheduled_task",
        summary: `Jadwal aktif: ${created.title}`,
        ok: true,
      };
      const reply = [
        `Siap! Perintah otomatis sudah saya aktifkan:`,
        `- **Aturan:** ${created.title}`,
        `- **Status:** ${created.status === "waiting_delay" ? `Menunggu countdown${rem}` : "Memantau kondisi secara real-time"}`,
        `- **Mode:** ${created.repeat ? "Berulang" : "Sekali jalan"}`,
        `- **ID:** \`${created.id}\``,
        "",
        `_Ketik \`/tasks\` untuk melihat sisa waktu, atau \`/cancel ${created.id}\` untuk membatalkan. Untuk perubahan mode baterai/kipas ASUS otomatis, pastikan Omni berjalan sebagai Administrator._`,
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
  const candidates = providerOrder({
    selected: settings.provider,
    mode,
    requiresVision: request.requiresVision,
  }).filter((provider) => providerIsConfigured(provider, settings));

  // Hybrid auto-fallback: in "auto" mode, if Ollama is installed locally,
  // include it as offline fallback automatically even if cloud keys aren't set or fail.
  if (settings.provider === "auto" && !candidates.includes("ollama")) {
    const localOllama = await detectOllamaStatus(settings.ollamaBaseUrl).catch(
      () => null,
    );
    if (localOllama && localOllama.installed && localOllama.models.length > 0) {
      candidates.push("ollama");
    }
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
      const created = createScheduledTask(parsedOfflineTask);
      const rem =
        created.status === "waiting_delay"
          ? ` (${formatRemainingTime(created.executeAt)})`
          : "";
      const action: ExecutedToolAction = {
        tool: "create_scheduled_task",
        summary: `Jadwal aktif: ${created.title}`,
        ok: true,
      };
      const reply = `Siap! Perintah otomatis sudah saya aktifkan secara lokal (tanpa perlu API key):\n- **Aturan:** ${created.title}\n- **Status:** ${created.status === "waiting_delay" ? `Menunggu countdown${rem}` : "Memantau kondisi"}\n- **Mode:** ${created.repeat ? "Berulang" : "Sekali jalan"}\n- **ID:** \`${created.id}\`\n\n_Tips: Ketik \`/tasks\` untuk cek sisa waktu atau \`/cancel ${created.id}\` untuk membatalkan. Pastikan Omni dijalankan sebagai Administrator bila mengubah mode baterai/kipas ASUS._`;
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

  for (const [index, provider] of candidates.entries()) {
    const apiKey = providerKey(provider, settings);
    if (!apiKey && provider !== "ollama") continue;

    const model = providerModel(provider, settings);
    const { controller, cleanup } = withTimeout(REQUEST_TIMEOUT_MS, options?.signal);

    try {
      logAiEvent("provider_selected", { provider, model });

      const conversation = [...messages];
      const executedTools: ExecutedToolAction[] = [];
      let finalResult: ChatProviderResult | null = null;

      for (let step = 0; step <= MAX_TOOL_STEPS; step++) {
        const allowToolThisTurn = toolsAllowed && step < MAX_TOOL_STEPS;
        const streamer = createToolSafeStreamer(
          allowToolThisTurn,
          options?.onEvent,
        );

        const result = await runProvider(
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

      if (index > 0) {
        logAiEvent("fallback_used", {
          provider,
          model: finalResult.model,
          previousError: lastError?.status,
        });
      }

      return {
        ok: true,
        message:
          index > 0
            ? `[Fallback: ${providerLabel(provider)}]\n${finalResult.message}`
            : finalResult.message,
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

  const { controller, cleanup } = withTimeout(TEST_TIMEOUT_MS);

  try {
    if (provider === "openai") {
      await testOpenAIProvider({ apiKey, model, signal: controller.signal });
    } else if (provider === "gemini") {
      await testGeminiProvider({ apiKey, model, signal: controller.signal });
    } else if (provider === "anthropic") {
      await testAnthropicProvider({ apiKey, model, signal: controller.signal });
    } else if (provider === "ollama") {
      await testOllamaProvider({
        baseUrl: settings.ollamaBaseUrl,
        model,
        signal: controller.signal,
      });
    } else {
      await testHuggingFaceProvider({
        apiKey,
        model,
        signal: controller.signal,
      });
    }

    const latencyMs = Date.now() - startedAt;
    logAiEvent("api_test", { provider, model, status: "connected", latencyMs });

    return {
      provider,
      ok: true,
      status: "connected",
      message: `${providerLabel(provider)} Connected`,
      latencyMs,
      testedAt: new Date().toISOString(),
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
