export type AiProvider =
  | "openai"
  | "gemini"
  | "anthropic"
  | "groq"
  | "openrouter"
  | "huggingface"
  | "ollama";
export type VisionProvider = AiProvider | "auto";
export type VisionMode = "general" | "coding" | "design";

export interface ProviderConnectionStatus {
  status:
    | "offline"
    | "connected"
    | "invalid_api_key"
    | "quota_exceeded"
    | "timeout"
    | "model_not_available"
    | "request_failed";
  message: string;
  latencyMs: number | null;
  testedAt?: string;
}

export interface ProviderTestResult {
  provider: AiProvider;
  ok: boolean;
  status:
    | "connected"
    | "missing_api_key"
    | "invalid_api_key"
    | "timeout"
    | "model_not_available"
    | "quota_exceeded"
    | "request_failed";
  message: string;
  latencyMs: number | null;
  testedAt: string;
  resolvedModel?: string;
}

export interface VisionSettings {
  provider: VisionProvider;
  openaiModel: string;
  geminiModel: string;
  anthropicModel: string;
  groqModel: string;
  openRouterModel: string;
  huggingFaceModel: string;
  ollamaModel: string;
  ollamaBaseUrl: string;
  ollamaEnabled: boolean;
  contextAwareChat: boolean;
  agenticToolsEnabled: boolean;
  hasOpenaiApiKey: boolean;
  hasGeminiApiKey: boolean;
  hasAnthropicApiKey: boolean;
  hasGroqApiKey: boolean;
  hasOpenRouterApiKey: boolean;
  hasHuggingFaceApiKey: boolean;
  maskedOpenaiApiKey: string;
  maskedGeminiApiKey: string;
  maskedAnthropicApiKey: string;
  maskedGroqApiKey: string;
  maskedOpenRouterApiKey: string;
  maskedHuggingFaceApiKey: string;
  providerStatus: Record<AiProvider, ProviderConnectionStatus>;
}

export interface VisionSettingsInput {
  provider: VisionProvider;
  openaiModel: string;
  geminiModel: string;
  anthropicModel?: string;
  groqModel?: string;
  openRouterModel?: string;
  huggingFaceModel?: string;
  ollamaModel?: string;
  ollamaBaseUrl?: string;
  ollamaEnabled?: boolean;
  contextAwareChat?: boolean;
  agenticToolsEnabled?: boolean;
  openaiApiKey?: string;
  geminiApiKey?: string;
  anthropicApiKey?: string;
  groqApiKey?: string;
  openRouterApiKey?: string;
  huggingFaceApiKey?: string;
  clearOpenaiApiKey?: boolean;
  clearGeminiApiKey?: boolean;
  clearAnthropicApiKey?: boolean;
  clearGroqApiKey?: boolean;
  clearOpenRouterApiKey?: boolean;
  clearHuggingFaceApiKey?: boolean;
}

export interface ScreenAnalysis {
  capturedAt: string;
  displayName: string;
  width: number;
  height: number;
  provider: AiProvider;
  analysis: string;
}

export interface OllamaLocalStatus {
  installed: boolean;
  running: boolean;
  binaryPath: string | null;
  baseUrl: string;
  models: string[];
  recommendedModel: string | null;
}
