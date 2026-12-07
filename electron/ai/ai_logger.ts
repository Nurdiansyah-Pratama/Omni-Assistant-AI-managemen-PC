import type { AiProvider } from "./base_provider";

type AiLogEvent =
  | "provider_selected"
  | "api_test"
  | "api_saved"
  | "api_removed"
  | "chat_request"
  | "vision_request"
  | "voice_transcribe"
  | "tool_executed"
  | "fallback_used"
  | "api_error";

export function logAiEvent(
  event: AiLogEvent,
  metadata: Record<string, unknown> = {},
) {
  const safeMetadata = { ...metadata };
  delete safeMetadata.apiKey;
  delete safeMetadata.openaiApiKey;
  delete safeMetadata.geminiApiKey;
  delete safeMetadata.anthropicApiKey;
  delete safeMetadata.groqApiKey;
  delete safeMetadata.openRouterApiKey;
  delete safeMetadata.huggingFaceApiKey;

  console.info("[omni-ai]", {
    event,
    ...safeMetadata,
    createdAt: new Date().toISOString(),
  });
}

export function providerLabel(provider: AiProvider | "auto") {
  if (provider === "openai") return "OpenAI";
  if (provider === "gemini") return "Gemini";
  if (provider === "anthropic") return "Claude";
  if (provider === "groq") return "Groq";
  if (provider === "openrouter") return "OpenRouter";
  if (provider === "huggingface") return "HuggingFace";
  if (provider === "ollama") return "Ollama Lokal";
  return "Auto";
}
