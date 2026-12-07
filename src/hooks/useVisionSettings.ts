import { useCallback, useEffect, useState } from "react";
import type {
  AiProvider,
  ProviderTestResult,
  VisionSettings,
  VisionSettingsInput,
} from "../types/vision";

const offline = {
  status: "offline" as const,
  message: "AI Offline - Provider belum dikonfigurasi",
  latencyMs: null,
};

const fallbackSettings: VisionSettings = {
  provider: "auto",
  openaiModel: "gpt-4.1-mini",
  geminiModel: "gemini-2.5-flash",
  anthropicModel: "claude-sonnet-4-5",
  groqModel: "llama-3.3-70b-versatile",
  openRouterModel: "openrouter/free",
  huggingFaceModel: "meta-llama/Llama-3.1-8B-Instruct",
  ollamaModel: "qwen3:4b",
  ollamaBaseUrl: "http://127.0.0.1:11434",
  ollamaEnabled: true,
  contextAwareChat: true,
  agenticToolsEnabled: true,
  hasOpenaiApiKey: false,
  hasGeminiApiKey: false,
  hasAnthropicApiKey: false,
  hasGroqApiKey: false,
  hasOpenRouterApiKey: false,
  hasHuggingFaceApiKey: false,
  maskedOpenaiApiKey: "",
  maskedGeminiApiKey: "",
  maskedAnthropicApiKey: "",
  maskedGroqApiKey: "",
  maskedOpenRouterApiKey: "",
  maskedHuggingFaceApiKey: "",
  providerStatus: {
    openai: offline,
    gemini: offline,
    anthropic: offline,
    groq: offline,
    openrouter: offline,
    huggingface: offline,
    ollama: {
      status: "offline",
      message: "Ollama Lokal nonaktif / belum dites",
      latencyMs: null,
    },
  },
};

export function useVisionSettings() {
  const [settings, setSettings] =
    useState<VisionSettings>(fallbackSettings);
  const [isLoading, setIsLoading] = useState(true);

  const refresh = useCallback(async () => {
    if (!window.assistant?.getVisionSettings) return;
    try {
      const next = await window.assistant.getVisionSettings();
      setSettings(next);
    } catch {}
  }, []);

  useEffect(() => {
    window.assistant
      ?.getVisionSettings()
      .then(setSettings)
      .finally(() => setIsLoading(false));
  }, []);

  const save = async (input: VisionSettingsInput) => {
    if (!window.assistant) return settings;
    const next = await window.assistant.saveVisionSettings(input);
    setSettings(next);
    return next;
  };

  const removeKey = async (provider: AiProvider) => {
    if (!window.assistant) return settings;
    const next = await window.assistant.removeProviderApiKey(provider);
    setSettings(next);
    return next;
  };

  const testProvider = async (provider: AiProvider) => {
    if (!window.assistant) {
      return null as ProviderTestResult | null;
    }
    const response = await window.assistant.testProvider(provider);
    setSettings(response.settings);
    return response.result;
  };

  const isConfigured =
    settings.provider === "auto"
      ? settings.hasOpenaiApiKey ||
        settings.hasGeminiApiKey ||
        settings.hasAnthropicApiKey ||
        settings.hasGroqApiKey ||
        settings.hasOpenRouterApiKey ||
        settings.hasHuggingFaceApiKey ||
        settings.ollamaEnabled
      : settings.provider === "openai"
        ? settings.hasOpenaiApiKey
        : settings.provider === "gemini"
          ? settings.hasGeminiApiKey
          : settings.provider === "anthropic"
            ? settings.hasAnthropicApiKey
            : settings.provider === "groq"
              ? settings.hasGroqApiKey
              : settings.provider === "openrouter"
                ? settings.hasOpenRouterApiKey
                : settings.provider === "ollama"
                  ? true
                  : settings.hasHuggingFaceApiKey;

  return { settings, isConfigured, isLoading, refresh, save, removeKey, testProvider };
}
