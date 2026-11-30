import {
  classifyHttpError,
  getErrorDetail,
  ProviderError,
  type ChatProviderInput,
  type ChatProviderResult,
  type StreamCallback,
} from "./base_provider";
import { buildSystemPrompt } from "./prompt_builder";

export const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434";

function normalizeBaseUrl(raw?: string) {
  const trimmed = (raw ?? DEFAULT_OLLAMA_BASE_URL).trim().replace(/\/+$/, "");
  return trimmed || DEFAULT_OLLAMA_BASE_URL;
}

export async function requestOllamaProvider(
  input: ChatProviderInput,
  onDelta?: StreamCallback,
): Promise<ChatProviderResult> {
  const startedAt = Date.now();
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  const stream = Boolean(onDelta);
  const systemPrompt =
    input.systemPromptOverride ??
    buildSystemPrompt({
      mode: input.mode,
      focus: input.focus,
      provider: "ollama",
      model: input.model,
      liveContextSummary: input.liveContextSummary,
      memoryNotes: input.memoryNotes,
      enableTools: input.enableTools,
    });

  let response: Response;
  try {
    response = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: input.model,
        stream,
        messages: [
          { role: "system", content: systemPrompt },
          ...input.messages,
        ],
        options: {
          temperature: 0.3,
          num_predict: 2048,
        },
      }),
      signal: input.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    throw new ProviderError(
      "request_failed",
      `Tidak bisa terhubung ke Ollama di ${baseUrl}. Pastikan Ollama berjalan.`,
    );
  }

  if (!response.ok) {
    const payload = (await response.json().catch(() => undefined)) as unknown;
    const detail = getErrorDetail(payload);
    throw classifyHttpError(
      response.status,
      detail ? `Ollama menolak request: ${detail}` : `Ollama error HTTP ${response.status}.`,
    );
  }

  if (stream && response.body && onDelta) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let fullText = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        try {
          const parsed = JSON.parse(line) as {
            message?: { content?: string };
            done?: boolean;
          };
          const delta = parsed.message?.content;
          if (typeof delta === "string" && delta) {
            fullText += delta;
            onDelta(delta);
          }
        } catch {
          // Ignore incomplete NDJSON line
        }
      }
    }

    const trimmed = fullText.trim();
    if (!trimmed) {
      throw new ProviderError("request_failed", "Ollama tidak mengembalikan jawaban teks.");
    }

    return {
      provider: "ollama",
      model: input.model,
      message: trimmed,
      latencyMs: Date.now() - startedAt,
    };
  }

  const payload = (await response.json().catch(() => undefined)) as {
    message?: { content?: string };
    error?: string;
  };

  if (payload?.error) {
    throw new ProviderError("request_failed", `Ollama: ${payload.error}`);
  }

  const message = payload?.message?.content?.trim();
  if (!message) {
    throw new ProviderError("request_failed", "Ollama tidak mengembalikan jawaban teks.");
  }

  return {
    provider: "ollama",
    model: input.model,
    message,
    latencyMs: Date.now() - startedAt,
  };
}

export async function testOllamaProvider(input: {
  baseUrl?: string;
  model: string;
  signal: AbortSignal;
}) {
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  let tagsRes: Response;
  try {
    tagsRes = await fetch(`${baseUrl}/api/tags`, {
      method: "GET",
      signal: input.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    throw new ProviderError(
      "request_failed",
      `Ollama offline di ${baseUrl}. Jalankan aplikasi Ollama terlebih dahulu.`,
    );
  }

  if (!tagsRes.ok) {
    throw classifyHttpError(tagsRes.status, `Ollama gagal diakses (${tagsRes.status}).`);
  }

  const data = (await tagsRes.json().catch(() => ({}))) as {
    models?: Array<{ name?: string }>;
  };
  const installed = (data.models ?? [])
    .map((m) => m.name)
    .filter((name): name is string => Boolean(name));

  if (installed.length > 0) {
    const wanted = input.model.toLowerCase();
    const matched = installed.some(
      (name) =>
        name.toLowerCase() === wanted ||
        name.toLowerCase().startsWith(`${wanted}:`),
    );
    if (!matched) {
      throw new ProviderError(
        "model_not_available",
        `Model "${input.model}" belum di-pull di Ollama. Tersedia: ${installed.slice(0, 4).join(", ")}`,
      );
    }
  }

  return {
    provider: "ollama" as const,
    model: input.model,
    message: "OK",
    latencyMs: 0,
  };
}
