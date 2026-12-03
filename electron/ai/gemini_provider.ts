import {
  classifyHttpError,
  getErrorDetail,
  ProviderError,
  type ChatProviderInput,
  type ChatProviderResult,
  type StreamCallback,
} from "./base_provider";
import { buildSystemPrompt } from "./prompt_builder";

function toGeminiContents(messages: ChatProviderInput["messages"]) {
  return messages.map((message) => ({
    role: message.role === "assistant" ? "model" : "user",
    parts: [{ text: message.content }],
  }));
}

export async function requestGeminiProvider(
  input: ChatProviderInput,
  onDelta?: StreamCallback,
): Promise<ChatProviderResult> {
  const startedAt = Date.now();
  const stream = Boolean(onDelta);
  const model = encodeURIComponent(input.model);
  const endpoint = stream
    ? `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`
    : `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

  const systemPrompt =
    input.systemPromptOverride ??
    buildSystemPrompt({
      mode: input.mode,
      focus: input.focus,
      provider: "gemini",
      model: input.model,
      liveContextSummary: input.liveContextSummary,
      memoryNotes: input.memoryNotes,
      enableTools: input.enableTools,
    });

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": input.apiKey,
    },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: systemPrompt }],
      },
      contents: toGeminiContents(input.messages),
      generationConfig: {
        temperature: 0.3,
        maxOutputTokens: 2048,
      },
    }),
    signal: input.signal,
  });

  if (!response.ok) {
    const payload = (await response.json().catch(() => undefined)) as unknown;
    const detail = getErrorDetail(payload);
    throw classifyHttpError(
      response.status,
      detail ? `Gemini menolak request: ${detail}` : "Request Gemini gagal.",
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
        if (!line.startsWith("data:")) continue;
        const dataStr = line.slice(5).trim();
        if (!dataStr || dataStr === "[DONE]") continue;
        try {
          const parsed = JSON.parse(dataStr) as {
            candidates?: Array<{
              content?: { parts?: Array<{ text?: string; thought?: boolean }> };
            }>;
          };
          const chunk = parsed.candidates?.[0]?.content?.parts
            ?.filter((part) => !part.thought)
            .map((part) => part.text ?? "")
            .join("");
          if (chunk) {
            fullText += chunk;
            onDelta(chunk);
          }
        } catch {
          // Ignore malformed chunk
        }
      }
    }

    const trimmed = fullText.trim();
    if (!trimmed) {
      throw new ProviderError("request_failed", "Gemini tidak mengembalikan jawaban teks.");
    }

    return {
      provider: "gemini",
      model: input.model,
      message: trimmed,
      latencyMs: Date.now() - startedAt,
    };
  }

  const payload = (await response.json().catch(() => undefined)) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string; thought?: boolean }> };
    }>;
  };

  const message = payload?.candidates?.[0]?.content?.parts
    ?.filter((part) => !part.thought)
    .map((part) => part.text ?? "")
    .join("")
    .trim();

  if (!message) {
    throw new ProviderError("request_failed", "Gemini tidak mengembalikan jawaban teks.");
  }

  return {
    provider: "gemini",
    model: input.model,
    message,
    latencyMs: Date.now() - startedAt,
  };
}

export async function discoverGeminiModels(input: {
  apiKey: string;
  signal: AbortSignal;
}): Promise<string[]> {
  try {
    const res = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=50",
      {
        method: "GET",
        headers: {
          "x-goog-api-key": input.apiKey,
        },
        signal: input.signal,
      },
    );
    if (!res.ok) return [];
    const data = (await res.json().catch(() => ({}))) as {
      models?: Array<{
        name?: string;
        supportedGenerationMethods?: string[];
      }>;
    };
    const usable = (data.models ?? [])
      .filter((m) =>
        m.supportedGenerationMethods?.includes("generateContent"),
      )
      .map((m) => (m.name ?? "").replace(/^models\//, ""))
      .filter(
        (name) =>
          name.startsWith("gemini-") &&
          !/embedding|imagen|veo|tts|audio|live|aqa|robotics/i.test(name),
      );

    // Prefer fast stable Flash models first
    const flash = usable.filter((n) => /flash/i.test(n) && !/exp|thinking/i.test(n));
    const others = usable.filter((n) => !flash.includes(n));
    return [...flash, ...others].slice(0, 6);
  } catch {
    return [];
  }
}

export async function testGeminiProvider(input: {
  apiKey: string;
  model: string;
  signal: AbortSignal;
}) {
  return requestGeminiProvider({
    apiKey: input.apiKey,
    model: input.model,
    mode: "general",
    messages: [{ role: "user", content: "Reply with OK." }],
    signal: input.signal,
    enableTools: false,
  });
}
