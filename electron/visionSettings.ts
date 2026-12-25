import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { logAiEvent } from "./ai/ai_logger";
import { clearProviderCooldown, testProvider } from "./ai/ai_router";
import {
  migrateLegacyModel,
  type AiProvider,
  type ProviderTestResult,
} from "./ai/base_provider";
import { DEFAULT_OLLAMA_BASE_URL } from "./ai/ollama_provider";
import { loadLocalEnvOnce } from "./env_loader";
import {
  decryptSecret,
  encryptSecret,
  maskSecret,
} from "./security/secure_store";

export type VisionProvider =
  | "openai"
  | "gemini"
  | "anthropic"
  | "groq"
  | "openrouter"
  | "huggingface"
  | "ollama"
  | "auto";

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
  openaiApiKey?: string;
  geminiApiKey?: string;
  anthropicApiKey?: string;
  groqApiKey?: string;
  openRouterApiKey?: string;
  huggingFaceApiKey?: string;
}

interface StoredVisionSettings {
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
  encryptedOpenaiApiKey?: string;
  encryptedGeminiApiKey?: string;
  encryptedAnthropicApiKey?: string;
  encryptedGroqApiKey?: string;
  encryptedOpenRouterApiKey?: string;
  encryptedHuggingFaceApiKey?: string;
  providerStatus?: Record<AiProvider, ProviderConnectionStatus>;
}

export interface PublicVisionSettings {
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

const offlineStatus: ProviderConnectionStatus = {
  status: "offline",
  message: "AI Offline - Provider belum dikonfigurasi",
  latencyMs: null,
};

const defaults: StoredVisionSettings = {
  provider: "auto",
  openaiModel: "gpt-4.1-mini",
  geminiModel: "gemini-2.5-flash",
  anthropicModel: "claude-sonnet-4-5",
  groqModel: "llama-3.3-70b-versatile",
  openRouterModel: "openrouter/free",
  huggingFaceModel: "meta-llama/Llama-3.1-8B-Instruct",
  ollamaModel: "qwen3.5:4b",
  ollamaBaseUrl: DEFAULT_OLLAMA_BASE_URL,
  ollamaEnabled: true,
  contextAwareChat: true,
  agenticToolsEnabled: true,
  providerStatus: {
    openai: { ...offlineStatus },
    gemini: { ...offlineStatus },
    anthropic: { ...offlineStatus },
    groq: { ...offlineStatus },
    openrouter: { ...offlineStatus },
    huggingface: { ...offlineStatus },
    ollama: {
      status: "offline",
      message: "Ollama Lokal siap dideteksi (klik Test / Deteksi)",
      latencyMs: null,
    },
  },
};

function getSettingsFile() {
  return path.join(app.getPath("userData"), "vision-settings.json");
}

function isVisionProvider(value: unknown): value is VisionProvider {
  return (
    value === "openai" ||
    value === "gemini" ||
    value === "anthropic" ||
    value === "groq" ||
    value === "openrouter" ||
    value === "huggingface" ||
    value === "ollama" ||
    value === "auto"
  );
}

function normalizeProviderStatus(
  input?: Partial<Record<AiProvider, ProviderConnectionStatus>>,
): Record<AiProvider, ProviderConnectionStatus> {
  return {
    openai: input?.openai ?? defaults.providerStatus!.openai,
    gemini: input?.gemini ?? defaults.providerStatus!.gemini,
    anthropic: input?.anthropic ?? defaults.providerStatus!.anthropic,
    groq: input?.groq ?? defaults.providerStatus!.groq,
    openrouter: input?.openrouter ?? defaults.providerStatus!.openrouter,
    huggingface: input?.huggingface ?? defaults.providerStatus!.huggingface,
    ollama: input?.ollama ?? defaults.providerStatus!.ollama,
  };
}

function readStoredSettings(): StoredVisionSettings {
  try {
    const parsed = JSON.parse(
      fs.readFileSync(getSettingsFile(), "utf8"),
    ) as Partial<StoredVisionSettings>;

    return {
      ...defaults,
      ...parsed,
      provider: isVisionProvider(parsed.provider) ? parsed.provider : defaults.provider,
      openaiModel: migrateLegacyModel(parsed.openaiModel || defaults.openaiModel),
      geminiModel: migrateLegacyModel(parsed.geminiModel || defaults.geminiModel),
      anthropicModel: migrateLegacyModel(
        parsed.anthropicModel || defaults.anthropicModel,
      ),
      groqModel: parsed.groqModel || defaults.groqModel,
      openRouterModel: parsed.openRouterModel || defaults.openRouterModel,
      huggingFaceModel: parsed.huggingFaceModel || defaults.huggingFaceModel,
      ollamaModel: parsed.ollamaModel || defaults.ollamaModel,
      ollamaBaseUrl: parsed.ollamaBaseUrl || defaults.ollamaBaseUrl,
      ollamaEnabled:
        typeof parsed.ollamaEnabled === "boolean"
          ? parsed.ollamaEnabled
          : defaults.ollamaEnabled,
      contextAwareChat:
        typeof parsed.contextAwareChat === "boolean"
          ? parsed.contextAwareChat
          : defaults.contextAwareChat,
      agenticToolsEnabled:
        typeof parsed.agenticToolsEnabled === "boolean"
          ? parsed.agenticToolsEnabled
          : defaults.agenticToolsEnabled,
      providerStatus: normalizeProviderStatus(parsed.providerStatus),
    };
  } catch {
    return defaults;
  }
}

function writeStoredSettings(value: StoredVisionSettings) {
  fs.mkdirSync(path.dirname(getSettingsFile()), { recursive: true });
  fs.writeFileSync(getSettingsFile(), JSON.stringify(value, null, 2));
}

function statusFromTest(result: ProviderTestResult): ProviderConnectionStatus {
  const status =
    result.status === "missing_api_key" ? "offline" : result.status;
  return {
    status,
    message: result.message,
    latencyMs: result.latencyMs,
    testedAt: result.testedAt,
  };
}

function parseEnvBoolean(value?: string) {
  if (!value) return undefined;
  const v = value.trim().toLowerCase();
  if (v === "true" || v === "1" || v === "yes") return true;
  if (v === "false" || v === "0" || v === "no") return false;
  return undefined;
}

export function getVisionSettings(): VisionSettings {
  loadLocalEnvOnce();
  const hasStoredFile = fs.existsSync(getSettingsFile());
  const stored = readStoredSettings();
  const envProvider = process.env.OMNI_AI_PROVIDER?.trim().toLowerCase();
  const envOllamaEnabled = parseEnvBoolean(process.env.OLLAMA_ENABLED);

  return {
    provider:
      !hasStoredFile && isVisionProvider(envProvider)
        ? envProvider
        : stored.provider,
    openaiModel:
      !hasStoredFile && process.env.OPENAI_MODEL?.trim()
        ? process.env.OPENAI_MODEL.trim()
        : stored.openaiModel,
    geminiModel:
      !hasStoredFile && process.env.GEMINI_MODEL?.trim()
        ? process.env.GEMINI_MODEL.trim()
        : stored.geminiModel,
    anthropicModel:
      !hasStoredFile && process.env.ANTHROPIC_MODEL?.trim()
        ? process.env.ANTHROPIC_MODEL.trim()
        : stored.anthropicModel,
    groqModel:
      !hasStoredFile && process.env.GROQ_MODEL?.trim()
        ? process.env.GROQ_MODEL.trim()
        : stored.groqModel,
    openRouterModel:
      !hasStoredFile && process.env.OPENROUTER_MODEL?.trim()
        ? process.env.OPENROUTER_MODEL.trim()
        : stored.openRouterModel,
    huggingFaceModel:
      !hasStoredFile && process.env.HF_MODEL?.trim()
        ? process.env.HF_MODEL.trim()
        : stored.huggingFaceModel,
    ollamaModel:
      !hasStoredFile && process.env.OLLAMA_MODEL?.trim()
        ? process.env.OLLAMA_MODEL.trim()
        : stored.ollamaModel,
    ollamaBaseUrl: process.env.OLLAMA_BASE_URL?.trim() || stored.ollamaBaseUrl,
    ollamaEnabled:
      !hasStoredFile && envOllamaEnabled !== undefined
        ? envOllamaEnabled
        : stored.ollamaEnabled,
    contextAwareChat: stored.contextAwareChat,
    agenticToolsEnabled: stored.agenticToolsEnabled,
    openaiApiKey:
      process.env.OPENAI_API_KEY?.trim() ||
      decryptSecret(stored.encryptedOpenaiApiKey),
    geminiApiKey:
      process.env.GEMINI_API_KEY?.trim() ||
      process.env.GOOGLE_API_KEY?.trim() ||
      decryptSecret(stored.encryptedGeminiApiKey),
    anthropicApiKey:
      process.env.ANTHROPIC_API_KEY?.trim() ||
      decryptSecret(stored.encryptedAnthropicApiKey),
    groqApiKey:
      process.env.GROQ_API_KEY?.trim() ||
      decryptSecret(stored.encryptedGroqApiKey),
    openRouterApiKey:
      process.env.OPENROUTER_API_KEY?.trim() ||
      decryptSecret(stored.encryptedOpenRouterApiKey),
    huggingFaceApiKey:
      process.env.HF_API_KEY?.trim() ||
      process.env.HUGGINGFACE_API_KEY?.trim() ||
      decryptSecret(stored.encryptedHuggingFaceApiKey),
  };
}

export function getPublicVisionSettings(): PublicVisionSettings {
  const settings = getVisionSettings();
  const stored = readStoredSettings();

  return {
    provider: settings.provider,
    openaiModel: settings.openaiModel,
    geminiModel: settings.geminiModel,
    anthropicModel: settings.anthropicModel,
    groqModel: settings.groqModel,
    openRouterModel: settings.openRouterModel,
    huggingFaceModel: settings.huggingFaceModel,
    ollamaModel: settings.ollamaModel,
    ollamaBaseUrl: settings.ollamaBaseUrl,
    ollamaEnabled: settings.ollamaEnabled,
    contextAwareChat: settings.contextAwareChat,
    agenticToolsEnabled: settings.agenticToolsEnabled,
    hasOpenaiApiKey: Boolean(settings.openaiApiKey),
    hasGeminiApiKey: Boolean(settings.geminiApiKey),
    hasAnthropicApiKey: Boolean(settings.anthropicApiKey),
    hasGroqApiKey: Boolean(settings.groqApiKey),
    hasOpenRouterApiKey: Boolean(settings.openRouterApiKey),
    hasHuggingFaceApiKey: Boolean(settings.huggingFaceApiKey),
    maskedOpenaiApiKey: maskSecret("openai", settings.openaiApiKey),
    maskedGeminiApiKey: maskSecret("gemini", settings.geminiApiKey),
    maskedAnthropicApiKey: maskSecret("anthropic", settings.anthropicApiKey),
    maskedGroqApiKey: maskSecret("groq", settings.groqApiKey),
    maskedOpenRouterApiKey: maskSecret("openrouter", settings.openRouterApiKey),
    maskedHuggingFaceApiKey: maskSecret(
      "huggingface",
      settings.huggingFaceApiKey,
    ),
    providerStatus: normalizeProviderStatus(stored.providerStatus),
  };
}

export function saveVisionSettings(input: {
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
}) {
  const current = readStoredSettings();
  const next: StoredVisionSettings = {
    provider: isVisionProvider(input.provider) ? input.provider : current.provider,
    openaiModel: input.openaiModel.trim() || defaults.openaiModel,
    geminiModel: input.geminiModel.trim() || defaults.geminiModel,
    anthropicModel:
      input.anthropicModel?.trim() || current.anthropicModel || defaults.anthropicModel,
    groqModel: input.groqModel?.trim() || current.groqModel || defaults.groqModel,
    openRouterModel:
      input.openRouterModel?.trim() ||
      current.openRouterModel ||
      defaults.openRouterModel,
    huggingFaceModel:
      input.huggingFaceModel?.trim() || defaults.huggingFaceModel,
    ollamaModel:
      input.ollamaModel?.trim() || current.ollamaModel || defaults.ollamaModel,
    ollamaBaseUrl:
      input.ollamaBaseUrl?.trim() || current.ollamaBaseUrl || defaults.ollamaBaseUrl,
    ollamaEnabled:
      typeof input.ollamaEnabled === "boolean"
        ? input.ollamaEnabled
        : current.ollamaEnabled,
    contextAwareChat:
      typeof input.contextAwareChat === "boolean"
        ? input.contextAwareChat
        : current.contextAwareChat,
    agenticToolsEnabled:
      typeof input.agenticToolsEnabled === "boolean"
        ? input.agenticToolsEnabled
        : current.agenticToolsEnabled,
    encryptedOpenaiApiKey: current.encryptedOpenaiApiKey,
    encryptedGeminiApiKey: current.encryptedGeminiApiKey,
    encryptedAnthropicApiKey: current.encryptedAnthropicApiKey,
    encryptedGroqApiKey: current.encryptedGroqApiKey,
    encryptedOpenRouterApiKey: current.encryptedOpenRouterApiKey,
    encryptedHuggingFaceApiKey: current.encryptedHuggingFaceApiKey,
    providerStatus: normalizeProviderStatus(current.providerStatus),
  };

  if (input.clearOpenaiApiKey) delete next.encryptedOpenaiApiKey;
  if (input.clearGeminiApiKey) delete next.encryptedGeminiApiKey;
  if (input.clearAnthropicApiKey) delete next.encryptedAnthropicApiKey;
  if (input.clearGroqApiKey) delete next.encryptedGroqApiKey;
  if (input.clearOpenRouterApiKey) delete next.encryptedOpenRouterApiKey;
  if (input.clearHuggingFaceApiKey) delete next.encryptedHuggingFaceApiKey;
  if (input.openaiApiKey?.trim()) {
    next.encryptedOpenaiApiKey = encryptSecret(input.openaiApiKey.trim());
    clearProviderCooldown("openai");
  }
  if (input.geminiApiKey?.trim()) {
    next.encryptedGeminiApiKey = encryptSecret(input.geminiApiKey.trim());
    clearProviderCooldown("gemini");
  }
  if (input.anthropicApiKey?.trim()) {
    next.encryptedAnthropicApiKey = encryptSecret(input.anthropicApiKey.trim());
    clearProviderCooldown("anthropic");
  }
  if (input.groqApiKey?.trim()) {
    next.encryptedGroqApiKey = encryptSecret(input.groqApiKey.trim());
    clearProviderCooldown("groq");
  }
  if (input.openRouterApiKey?.trim()) {
    next.encryptedOpenRouterApiKey = encryptSecret(input.openRouterApiKey.trim());
    clearProviderCooldown("openrouter");
  }
  if (input.huggingFaceApiKey?.trim()) {
    next.encryptedHuggingFaceApiKey = encryptSecret(
      input.huggingFaceApiKey.trim(),
    );
    clearProviderCooldown("huggingface");
  }
  if (next.openaiModel !== current.openaiModel) clearProviderCooldown("openai");
  if (next.geminiModel !== current.geminiModel) clearProviderCooldown("gemini");
  if (next.anthropicModel !== current.anthropicModel) clearProviderCooldown("anthropic");
  if (next.groqModel !== current.groqModel) clearProviderCooldown("groq");
  if (next.openRouterModel !== current.openRouterModel) clearProviderCooldown("openrouter");
  if (next.huggingFaceModel !== current.huggingFaceModel) clearProviderCooldown("huggingface");
  if (next.ollamaEnabled || next.ollamaModel !== current.ollamaModel) {
    clearProviderCooldown("ollama");
  }

  writeStoredSettings(next);
  logAiEvent("api_saved", { provider: next.provider });
  return getPublicVisionSettings();
}

export function updateProviderRuntimeState(
  provider: AiProvider,
  update: {
    status?: ProviderConnectionStatus;
    resolvedModel?: string;
  },
) {
  try {
    const current = readStoredSettings();
    const next: StoredVisionSettings = {
      ...current,
      providerStatus: {
        ...normalizeProviderStatus(current.providerStatus),
        ...(update.status ? { [provider]: update.status } : {}),
      },
    };
    if (update.resolvedModel?.trim()) {
      const m = update.resolvedModel.trim();
      if (provider === "openai") next.openaiModel = m;
      else if (provider === "gemini") next.geminiModel = m;
      else if (provider === "anthropic") next.anthropicModel = m;
      else if (provider === "groq") next.groqModel = m;
      else if (provider === "openrouter") next.openRouterModel = m;
      else if (provider === "huggingface") next.huggingFaceModel = m;
      else if (provider === "ollama") next.ollamaModel = m;
    }
    writeStoredSettings(next);
  } catch {
    // Runtime status sync should never crash chat
  }
}

export function removeProviderApiKey(provider: AiProvider) {
  const current = readStoredSettings();
  const next: StoredVisionSettings = {
    ...current,
    providerStatus: {
      ...normalizeProviderStatus(current.providerStatus),
      [provider]: {
        status: "offline",
        message:
          provider === "ollama"
            ? "Ollama Lokal dinonaktifkan"
            : "AI Offline - Provider belum dikonfigurasi",
        latencyMs: null,
        testedAt: new Date().toISOString(),
      },
    },
  };

  if (provider === "openai") delete next.encryptedOpenaiApiKey;
  if (provider === "gemini") delete next.encryptedGeminiApiKey;
  if (provider === "anthropic") delete next.encryptedAnthropicApiKey;
  if (provider === "groq") delete next.encryptedGroqApiKey;
  if (provider === "openrouter") delete next.encryptedOpenRouterApiKey;
  if (provider === "huggingface") delete next.encryptedHuggingFaceApiKey;
  if (provider === "ollama") next.ollamaEnabled = false;

  writeStoredSettings(next);
  logAiEvent("api_removed", { provider });
  return getPublicVisionSettings();
}

export async function testVisionProvider(provider: AiProvider) {
  clearProviderCooldown(provider);
  const result = await testProvider(provider);
  updateProviderRuntimeState(provider, {
    status: statusFromTest(result),
    resolvedModel: result.ok ? result.resolvedModel : undefined,
  });
  return {
    settings: getPublicVisionSettings(),
    result,
  };
}
