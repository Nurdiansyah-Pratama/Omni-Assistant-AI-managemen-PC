import {
  classifyHttpError,
  getErrorDetail,
  ProviderError,
  type ChatProviderInput,
  type ChatProviderResult,
  type StreamCallback,
} from "./base_provider";
import { buildSystemPrompt } from "./prompt_builder";

const GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions";

function stripInlineThink(text: string) {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}

export async function requestGroqProvider(
  input: ChatProviderInput,
  onDelta?: StreamCallback,
): Promise<ChatProviderResult> {
  const startedAt = Date.now();
  const stream = Boolean(onDelta);
  const systemPrompt =
    input.systemPromptOverride ??
    buildSystemPrompt({
      mode: input.mode,
      focus: input.focus,
      provider: "groq",
      model: input.model,
      liveContextSummary: input.liveContextSummary,
      memoryNotes: input.memoryNotes,
      enableTools: input.enableTools,
    });

  const response = await fetch(GROQ_CHAT_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: input.model,
      messages: [
        { role: "system", content: systemPrompt },
        ...input.messages,
      ],
      max_tokens: 2048,
      temperature: 0.3,
      stream,
    }),
    signal: input.signal,
  });

  if (!response.ok) {
    const payload = (await response.json().catch(() => undefined)) as unknown;
    const detail = getErrorDetail(payload);
    throw classifyHttpError(
      response.status,
      detail ? `Groq menolak request: ${detail}` : "Request Groq gagal.",
    );
  }

  if (stream && response.body && onDelta) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let fullText = "";
    let inThink = false;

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
            choices?: Array<{ delta?: { content?: string } }>;
          };
          const delta = parsed.choices?.[0]?.delta?.content;
          if (typeof delta === "string" && delta) {
            fullText += delta;
            if (delta.includes("<think>")) inThink = true;
            if (!inThink) {
              onDelta(delta);
            } else if (delta.includes("</think>")) {
              inThink = false;
              const after = delta.split("</think>").slice(1).join("</think>");
              if (after) onDelta(after);
            }
          }
        } catch {
          // Ignore malformed chunk
        }
      }
    }

    const trimmed = stripInlineThink(fullText);
    if (!trimmed) {
      throw new ProviderError(
        "request_failed",
        "Groq tidak mengembalikan jawaban teks.",
      );
    }

    return {
      provider: "groq",
      model: input.model,
      message: trimmed,
      latencyMs: Date.now() - startedAt,
    };
  }

  const payload = (await response.json().catch(() => undefined)) as {
    choices?: Array<{ message?: { content?: string } }>;
  };

  const message = stripInlineThink(payload?.choices?.[0]?.message?.content ?? "");
  if (!message) {
    throw new ProviderError(
      "request_failed",
      "Groq tidak mengembalikan jawaban teks.",
    );
  }

  return {
    provider: "groq",
    model: input.model,
    message,
    latencyMs: Date.now() - startedAt,
  };
}

export async function testGroqProvider(input: {
  apiKey: string;
  model: string;
  signal: AbortSignal;
}) {
  return requestGroqProvider({
    apiKey: input.apiKey,
    model: input.model,
    mode: "general",
    messages: [{ role: "user", content: "Reply with OK." }],
    signal: input.signal,
    enableTools: false,
  });
}
