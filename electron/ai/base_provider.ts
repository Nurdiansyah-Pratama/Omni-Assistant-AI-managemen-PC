import type { VisionMode } from "../vision";
import type { VisionProvider } from "../visionSettings";

export type AiProvider = Exclude<VisionProvider, "auto">;
export type ProviderStatusCode =
  | "connected"
  | "missing_api_key"
  | "invalid_api_key"
  | "timeout"
  | "model_not_available"
  | "quota_exceeded"
  | "request_failed";

export interface ProviderTestResult {
  provider: AiProvider;
  ok: boolean;
  status: ProviderStatusCode;
  message: string;
  latencyMs: number | null;
  testedAt: string;
  resolvedModel?: string;
}

export type StreamCallback = (delta: string) => void;

export interface ChatProviderInput {
  apiKey: string;
  model: string;
  baseUrl?: string;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  mode: VisionMode;
  focus?: string;
  liveContextSummary?: string;
  memoryNotes?: string[];
  enableTools?: boolean;
  systemPromptOverride?: string;
  onStatus?: (status: string) => void;
  signal: AbortSignal;
}

export interface ChatProviderResult {
  message: string;
  provider: AiProvider;
  model: string;
  latencyMs: number;
}

export class ProviderError extends Error {
  status: ProviderStatusCode;

  constructor(status: ProviderStatusCode, message: string) {
    super(message);
    this.name = "ProviderError";
    this.status = status;
  }
}

export const LEGACY_MODEL_MIGRATIONS: Record<string, string> = {
  "gpt-5.5": "gpt-4.1-mini",
  "gpt-6.1-terra": "gpt-4.1-mini",
  "gpt-6.2-sol": "gpt-5-mini",
  "gpt-6-luna": "gpt-4o-mini",
  "gemini-3.5-flash": "gemini-2.5-flash",
  "gemini-3.8-flash": "gemini-2.5-flash",
  "gemini-4-hydrogen": "gemini-2.5-flash",
  "gemini-4-argon": "gemini-2.5-flash-lite",
  "claude-sonnet-5-5": "claude-sonnet-4-5",
  "claude-haiku-5-5": "claude-haiku-4-5",
  "claude-opus-5-5": "claude-sonnet-4-5",
};

export const PROVIDER_FALLBACK_MODELS: Record<
  Exclude<AiProvider, "ollama">,
  string[]
> = {
  openai: ["gpt-4.1-mini", "gpt-4o-mini", "gpt-5-mini"],
  gemini: ["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.0-flash"],
  anthropic: [
    "claude-sonnet-4-5",
    "claude-haiku-4-5",
    "claude-3-5-sonnet-latest",
  ],
  huggingface: [
    "Qwen/Qwen2.5-7B-Instruct",
    "meta-llama/Llama-3.1-8B-Instruct",
    "Qwen/Qwen2.5-Coder-7B-Instruct",
  ],
};

export function migrateLegacyModel(model: string): string {
  const trimmed = model.trim();
  return LEGACY_MODEL_MIGRATIONS[trimmed.toLowerCase()] ?? trimmed;
}

export function classifyHttpError(status: number, fallback: string) {
  const lower = fallback.toLowerCase();

  if (
    status === 401 ||
    status === 403 ||
    /api[_ ]?key.*(invalid|expired|not valid|revoked|missing)|expired.*key|invalid_api_key|incorrect api key|authentication_error|permission_denied|unauthenticated/i.test(
      lower,
    )
  ) {
    return new ProviderError(
      "invalid_api_key",
      /expired|kedaluarsa|kedaluwarsa/i.test(lower)
        ? "API Key kedaluwarsa"
        : "API Key salah atau tidak valid",
    );
  }

  if (
    status === 429 ||
    status === 402 ||
    /quota|rate[_ ]?limit|resource_exhausted|insufficient_quota|credit balance|billing|exceeded your current quota|too many requests|limit/i.test(
      lower,
    )
  ) {
    return new ProviderError("quota_exceeded", "Kuota / limit API habis");
  }

  if (
    status === 404 ||
    /model.*not found|not_found|does not exist|not supported for generatecontent|model_not_available|unsupported model/i.test(
      lower,
    )
  ) {
    return new ProviderError("model_not_available", "Model tidak tersedia");
  }

  return new ProviderError("request_failed", fallback);
}

export function getErrorDetail(payload: unknown) {
  if (!payload || typeof payload !== "object") return undefined;
  if (
    "error" in payload &&
    payload.error &&
    typeof payload.error === "object" &&
    "message" in payload.error &&
    typeof payload.error.message === "string"
  ) {
    return payload.error.message;
  }
  if ("error" in payload && typeof payload.error === "string") {
    return payload.error;
  }
  return undefined;
}
