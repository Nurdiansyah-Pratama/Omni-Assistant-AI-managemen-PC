import {
  classifyHttpError,
  getErrorDetail,
  ProviderError,
  type ChatProviderInput,
  type ChatProviderResult,
  type StreamCallback,
} from "./base_provider";
import { buildSystemPrompt } from "./prompt_builder";

const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";

function extractAnthropicText(payload: unknown) {
  if (!payload || typeof payload !== "object") return undefined;
  if (!("content" in payload) || !Array.isArray(payload.content)) return undefined;

  const text = payload.content
    .filter(
      (block): block is { type: string; text: string } =>
        Boolean(block) &&
        typeof block === "object" &&
        "type" in block &&
        block.type === "text" &&
        "text" in block &&
        typeof block.text === "string",
    )
    .map((block) => block.text)
    .join("")
    .trim();

  return text || undefined;
}

export async function requestAnthropicProvider(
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
      provider: "anthropic",
      model: input.model,
      liveContextSummary: input.liveContextSummary,
      memoryNotes: input.memoryNotes,
      enableTools: input.enableTools,
    });

  const response = await fetch(ANTHROPIC_MESSAGES_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": input.apiKey,
      "anthropic-version": ANTHROPIC_VERSION,
    },
    body: JSON.stringify({
      model: input.model,
      max_tokens: 2048,
      system: systemPrompt,
      messages: input.messages.map((m) => ({
        role: m.role,
        content: m.content,
      })),
      stream,
    }),
    signal: input.signal,
  });

  if (!response.ok) {
    const payload = (await response.json().catch(() => undefined)) as unknown;
    const detail = getErrorDetail(payload);
    throw classifyHttpError(
      response.status,
      detail ? `Claude menolak request: ${detail}` : "Request Anthropic Claude gagal.",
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
            type?: string;
            delta?: { type?: string; text?: string };
          };
          if (
            parsed.type === "content_block_delta" &&
            parsed.delta?.type === "text_delta" &&
            typeof parsed.delta.text === "string"
          ) {
            fullText += parsed.delta.text;
            onDelta(parsed.delta.text);
          }
        } catch {
          // Ignore malformed partial SSE frames
        }
      }
    }

    const trimmed = fullText.trim();
    if (!trimmed) {
      throw new ProviderError("request_failed", "Claude tidak mengembalikan jawaban teks.");
    }

    return {
      provider: "anthropic",
      model: input.model,
      message: trimmed,
      latencyMs: Date.now() - startedAt,
    };
  }

  const payload = (await response.json().catch(() => undefined)) as unknown;
  const message = extractAnthropicText(payload);
  if (!message) {
    throw new ProviderError("request_failed", "Claude tidak mengembalikan jawaban teks.");
  }

  return {
    provider: "anthropic",
    model: input.model,
    message,
    latencyMs: Date.now() - startedAt,
  };
}

export async function testAnthropicProvider(input: {
  apiKey: string;
  model: string;
  signal: AbortSignal;
}) {
  return requestAnthropicProvider({
    apiKey: input.apiKey,
    model: input.model,
    mode: "general",
    messages: [{ role: "user", content: "Reply with OK." }],
    signal: input.signal,
    enableTools: false,
  });
}
