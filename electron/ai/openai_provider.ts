import {
  classifyHttpError,
  getErrorDetail,
  ProviderError,
  type ChatProviderInput,
  type ChatProviderResult,
  type StreamCallback,
} from "./base_provider";
import { buildSystemPrompt } from "./prompt_builder";

const OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses";

function getOutputText(payload: unknown) {
  if (!payload || typeof payload !== "object") return undefined;
  if ("output_text" in payload && typeof payload.output_text === "string") {
    return payload.output_text.trim();
  }
  if (!("output" in payload) || !Array.isArray(payload.output)) return undefined;

  for (const item of payload.output) {
    if (!item || typeof item !== "object") continue;
    if (!("content" in item) || !Array.isArray(item.content)) continue;
    for (const content of item.content) {
      if (
        content &&
        typeof content === "object" &&
        "type" in content &&
        content.type === "output_text" &&
        "text" in content &&
        typeof content.text === "string"
      ) {
        return content.text.trim();
      }
    }
  }

  return undefined;
}

export async function requestOpenAIProvider(
  input: ChatProviderInput,
  onDelta?: StreamCallback,
): Promise<ChatProviderResult> {
  const startedAt = Date.now();
  const stream = Boolean(onDelta);
  const instructions =
    input.systemPromptOverride ??
    buildSystemPrompt({
      mode: input.mode,
      focus: input.focus,
      provider: "openai",
      model: input.model,
      liveContextSummary: input.liveContextSummary,
      memoryNotes: input.memoryNotes,
      enableTools: input.enableTools,
    });

  const response = await fetch(OPENAI_RESPONSES_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: input.model,
      instructions,
      input: input.messages,
      max_output_tokens: 2048,
      stream,
    }),
    signal: input.signal,
  });

  if (!response.ok) {
    const payload = (await response.json().catch(() => undefined)) as unknown;
    const detail = getErrorDetail(payload);
    throw classifyHttpError(
      response.status,
      detail ? `OpenAI menolak request: ${detail}` : "Request OpenAI gagal.",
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
            delta?: string;
            text?: string;
          };
          if (
            parsed.type === "response.output_text.delta" &&
            typeof parsed.delta === "string"
          ) {
            fullText += parsed.delta;
            onDelta(parsed.delta);
          } else if (
            parsed.type === "response.output_text.done" &&
            !fullText &&
            typeof parsed.text === "string"
          ) {
            fullText = parsed.text;
            onDelta(parsed.text);
          }
        } catch {
          // Ignore incomplete SSE line
        }
      }
    }

    const trimmed = fullText.trim();
    if (!trimmed) {
      throw new ProviderError("request_failed", "OpenAI tidak mengembalikan jawaban teks.");
    }

    return {
      provider: "openai",
      model: input.model,
      message: trimmed,
      latencyMs: Date.now() - startedAt,
    };
  }

  const payload = (await response.json().catch(() => undefined)) as unknown;
  const message = getOutputText(payload);
  if (!message) {
    throw new ProviderError("request_failed", "OpenAI tidak mengembalikan jawaban teks.");
  }

  return {
    provider: "openai",
    model: input.model,
    message,
    latencyMs: Date.now() - startedAt,
  };
}

export async function testOpenAIProvider(input: {
  apiKey: string;
  model: string;
  signal: AbortSignal;
}) {
  return requestOpenAIProvider({
    apiKey: input.apiKey,
    model: input.model,
    mode: "general",
    messages: [{ role: "user", content: "Reply with OK." }],
    signal: input.signal,
    enableTools: false,
  });
}
