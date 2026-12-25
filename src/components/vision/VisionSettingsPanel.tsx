import { useCallback, useEffect, useState } from "react";
import type {
  AiProvider,
  OllamaLocalStatus,
  ProviderTestResult,
  VisionProvider,
  VisionSettings,
  VisionSettingsInput,
} from "../../types/vision";

interface VisionSettingsPanelProps {
  settings: VisionSettings;
  onSave: (input: VisionSettingsInput) => Promise<VisionSettings>;
  onRemoveApiKey: (provider: AiProvider) => Promise<VisionSettings>;
  onTestProvider: (provider: AiProvider) => Promise<ProviderTestResult | null>;
  onClose: () => void;
}

const providerOptions: Array<{ id: VisionProvider; label: string }> = [
  { id: "auto", label: "Auto" },
  { id: "gemini", label: "Gemini" },
  { id: "groq", label: "Groq" },
  { id: "openrouter", label: "OpenRouter" },
  { id: "openai", label: "OpenAI" },
  { id: "anthropic", label: "Claude" },
  { id: "huggingface", label: "HF" },
  { id: "ollama", label: "Ollama" },
];

const cloudProviderRows: Array<{
  id: Exclude<AiProvider, "ollama">;
  label: string;
  keyPlaceholder: string;
  modelLabel: string;
  presets: string[];
}> = [
  {
    id: "gemini",
    label: "Google Gemini (Gratis · Chat + Vision)",
    keyPlaceholder: "AIza...",
    modelLabel: "Model Gemini",
    presets: ["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.0-flash"],
  },
  {
    id: "groq",
    label: "Groq (Gratis Cepat · Tanpa Kartu Kredit)",
    keyPlaceholder: "gsk_...",
    modelLabel: "Model Groq",
    presets: [
      "llama-3.3-70b-versatile",
      "llama-3.1-8b-instant",
      "qwen/qwen3-32b",
    ],
  },
  {
    id: "openrouter",
    label: "OpenRouter (Model :free · Tanpa Kartu Kredit)",
    keyPlaceholder: "sk-or-...",
    modelLabel: "Model OpenRouter",
    presets: [
      "openrouter/free",
      "meta-llama/llama-3.3-70b-instruct:free",
      "google/gemma-3-27b-it:free",
    ],
  },
  {
    id: "openai",
    label: "OpenAI (Chat + Vision + Voice)",
    keyPlaceholder: "sk-...",
    modelLabel: "Model OpenAI",
    presets: ["gpt-4.1-mini", "gpt-4o-mini", "gpt-5-mini"],
  },
  {
    id: "anthropic",
    label: "Anthropic Claude (Chat + Vision)",
    keyPlaceholder: "sk-ant-...",
    modelLabel: "Model Claude",
    presets: ["claude-sonnet-4-5", "claude-haiku-4-5", "claude-3-5-sonnet-latest"],
  },
  {
    id: "huggingface",
    label: "HuggingFace (Router Gratis)",
    keyPlaceholder: "hf_...",
    modelLabel: "Model HuggingFace",
    presets: [
      "meta-llama/Llama-3.1-8B-Instruct",
      "Qwen/Qwen2.5-72B-Instruct",
      "Qwen/Qwen2.5-Coder-7B-Instruct",
    ],
  },
];

const ollamaPresets = ["qwen3.5:4b", "qwen3.5:2b", "phi4-mini", "llama3.2:3b"];

export function VisionSettingsPanel({
  settings,
  onSave,
  onRemoveApiKey,
  onTestProvider,
  onClose,
}: VisionSettingsPanelProps) {
  const [provider, setProvider] = useState<VisionProvider>(settings.provider);
  const [openaiModel, setOpenaiModel] = useState(settings.openaiModel);
  const [geminiModel, setGeminiModel] = useState(settings.geminiModel);
  const [anthropicModel, setAnthropicModel] = useState(settings.anthropicModel);
  const [groqModel, setGroqModel] = useState(settings.groqModel);
  const [openRouterModel, setOpenRouterModel] = useState(settings.openRouterModel);
  const [huggingFaceModel, setHuggingFaceModel] = useState(
    settings.huggingFaceModel,
  );
  const [ollamaModel, setOllamaModel] = useState(settings.ollamaModel);
  const [ollamaBaseUrl, setOllamaBaseUrl] = useState(settings.ollamaBaseUrl);
  const [ollamaEnabled, setOllamaEnabled] = useState(settings.ollamaEnabled);
  const [contextAwareChat, setContextAwareChat] = useState(
    settings.contextAwareChat,
  );
  const [agenticToolsEnabled, setAgenticToolsEnabled] = useState(
    settings.agenticToolsEnabled,
  );
  const [openaiApiKey, setOpenaiApiKey] = useState("");
  const [geminiApiKey, setGeminiApiKey] = useState("");
  const [anthropicApiKey, setAnthropicApiKey] = useState("");
  const [groqApiKey, setGroqApiKey] = useState("");
  const [openRouterApiKey, setOpenRouterApiKey] = useState("");
  const [huggingFaceApiKey, setHuggingFaceApiKey] = useState("");
  const [isBusy, setIsBusy] = useState<AiProvider | "save" | null>(null);
  const [status, setStatus] = useState("");
  const [ollamaLocal, setOllamaLocal] = useState<OllamaLocalStatus | null>(null);
  const [ollamaBusy, setOllamaBusy] = useState(false);

  const refreshOllamaLocal = useCallback(async (url?: string) => {
    if (!window.assistant?.detectOllama) return;
    setOllamaBusy(true);
    try {
      const detected = await window.assistant.detectOllama(url);
      setOllamaLocal(detected);
    } finally {
      setOllamaBusy(false);
    }
  }, []);

  useEffect(() => {
    void refreshOllamaLocal(settings.ollamaBaseUrl);
  }, [refreshOllamaLocal, settings.ollamaBaseUrl]);

  const handleStartOllama = async () => {
    if (!window.assistant?.startOllama) return;
    setOllamaBusy(true);
    setStatus("Menyalakan server Ollama lokal...");
    try {
      const res = await window.assistant.startOllama(ollamaBaseUrl);
      setOllamaLocal(res);
      if (res.running) {
        if (res.recommendedModel && !res.models.includes(ollamaModel)) {
          setOllamaModel(res.recommendedModel);
        }
        setStatus(
          `Ollama aktif (${res.models.length} model lokal terdeteksi).`,
        );
      } else {
        setStatus(
          "Ollama belum merespons. Coba buka aplikasi Ollama dari Start Menu lalu klik Deteksi.",
        );
      }
    } finally {
      setOllamaBusy(false);
    }
  };

  useEffect(() => {
    setProvider(settings.provider);
    setOpenaiModel(settings.openaiModel);
    setGeminiModel(settings.geminiModel);
    setAnthropicModel(settings.anthropicModel);
    setGroqModel(settings.groqModel);
    setOpenRouterModel(settings.openRouterModel);
    setHuggingFaceModel(settings.huggingFaceModel);
    setOllamaModel(settings.ollamaModel);
    setOllamaBaseUrl(settings.ollamaBaseUrl);
    setOllamaEnabled(settings.ollamaEnabled);
    setContextAwareChat(settings.contextAwareChat);
    setAgenticToolsEnabled(settings.agenticToolsEnabled);
  }, [settings]);

  const buildInput = (override?: Partial<VisionSettingsInput>): VisionSettingsInput => ({
    provider,
    openaiModel,
    geminiModel,
    anthropicModel,
    groqModel,
    openRouterModel,
    huggingFaceModel,
    ollamaModel,
    ollamaBaseUrl,
    ollamaEnabled,
    contextAwareChat,
    agenticToolsEnabled,
    openaiApiKey,
    geminiApiKey,
    anthropicApiKey,
    groqApiKey,
    openRouterApiKey,
    huggingFaceApiKey,
    ...override,
  });

  const saveSettings = async (override?: Partial<VisionSettingsInput>) => {
    const next = await onSave(buildInput(override));
    setOpenaiApiKey("");
    setGeminiApiKey("");
    setAnthropicApiKey("");
    setGroqApiKey("");
    setOpenRouterApiKey("");
    setHuggingFaceApiKey("");
    return next;
  };

  const handleSave = async () => {
    setIsBusy("save");
    setStatus("Menyimpan & memverifikasi koneksi AI...");
    const newlyEntered: AiProvider[] = [];
    if (openaiApiKey.trim()) newlyEntered.push("openai");
    if (geminiApiKey.trim()) newlyEntered.push("gemini");
    if (anthropicApiKey.trim()) newlyEntered.push("anthropic");
    if (groqApiKey.trim()) newlyEntered.push("groq");
    if (openRouterApiKey.trim()) newlyEntered.push("openrouter");
    if (huggingFaceApiKey.trim()) newlyEntered.push("huggingface");
    if (ollamaEnabled && settings.providerStatus.ollama?.status !== "connected") {
      newlyEntered.push("ollama");
    }

    try {
      await saveSettings();
      if (newlyEntered.length > 0) {
        const summaries: string[] = [];
        for (const p of newlyEntered) {
          const result = await onTestProvider(p);
          if (result) {
            summaries.push(`${formatProvider(p)}: ${formatTestResult(result)}`);
          }
        }
        setStatus(
          summaries.length > 0
            ? summaries.join(" · ")
            : "Pengaturan AI tersimpan terenkripsi.",
        );
      } else {
        setStatus("Pengaturan AI tersimpan terenkripsi.");
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Pengaturan gagal disimpan.");
    } finally {
      setIsBusy(null);
    }
  };

  const handleSaveProvider = async (target: AiProvider) => {
    setIsBusy(target);
    setStatus(`Menyimpan & menyambungkan ${formatProvider(target)}...`);
    try {
      const saved = await saveSettings();
      const hasCredential =
        target === "ollama"
          ? saved.ollamaEnabled || saved.provider === "ollama"
          : target === "openai"
            ? saved.hasOpenaiApiKey
            : target === "gemini"
              ? saved.hasGeminiApiKey
              : target === "anthropic"
                ? saved.hasAnthropicApiKey
                : target === "groq"
                  ? saved.hasGroqApiKey
                  : target === "openrouter"
                    ? saved.hasOpenRouterApiKey
                    : saved.hasHuggingFaceApiKey;

      if (hasCredential) {
        const result = await onTestProvider(target);
        if (target === "ollama") {
          void refreshOllamaLocal(ollamaBaseUrl);
        }
        setStatus(
          result
            ? `${formatProvider(target)}: ${formatTestResult(result)}`
            : `${formatProvider(target)} tersimpan.`,
        );
      } else {
        setStatus(`${formatProvider(target)} tersimpan (belum ada API key).`);
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Gagal menyimpan.");
    } finally {
      setIsBusy(null);
    }
  };

  const handleRemove = async (target: AiProvider) => {
    setIsBusy(target);
    setStatus("");
    try {
      await onRemoveApiKey(target);
      if (target === "openai") setOpenaiApiKey("");
      if (target === "gemini") setGeminiApiKey("");
      if (target === "anthropic") setAnthropicApiKey("");
      if (target === "groq") setGroqApiKey("");
      if (target === "openrouter") setOpenRouterApiKey("");
      if (target === "huggingface") setHuggingFaceApiKey("");
      if (target === "ollama") setOllamaEnabled(false);
      setStatus(`${formatProvider(target)} direset.`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Gagal menghapus.");
    } finally {
      setIsBusy(null);
    }
  };

  const handleTest = async (target: AiProvider) => {
    setIsBusy(target);
    setStatus("");
    try {
      await saveSettings();
      const result = await onTestProvider(target);
      setStatus(
        result
          ? `${formatProvider(target)}: ${formatTestResult(result)}`
          : "Test API tidak tersedia.",
      );
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Test API gagal.");
    } finally {
      setIsBusy(null);
    }
  };

  const ollamaStatus = settings.providerStatus.ollama;

  return (
    <section className="max-h-[450px] overflow-y-auto border-b border-slate-200 bg-slate-50 px-4 py-3">
      <div className="mb-3 flex items-center justify-between">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            Pengaturan AI, Agent &amp; Vision
          </h2>
          <p className="text-[11px] text-slate-500">
            Mendukung Gemini, Groq, OpenRouter, OpenAI, Claude, HF &amp; Ollama Lokal.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg px-2 py-1 text-xs text-slate-500 hover:bg-slate-200"
        >
          Tutup
        </button>
      </div>

      {/* Mode Provider */}
      <div className="mb-3">
        <p className="mb-1 text-[11px] font-semibold text-slate-700">
          Provider aktif
        </p>
        <div className="grid grid-cols-4 gap-1.5">
          {providerOptions.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setProvider(item.id)}
              className={`rounded-xl border px-2 py-1.5 text-[10px] font-semibold transition ${
                provider === item.id
                  ? "border-indigo-500 bg-indigo-50 text-indigo-700"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
        <p className="mt-1.5 text-[10px] text-slate-500">
          Mode <strong>Auto</strong> otomatis memakai provider <strong>Connected</strong>{" "}
          terbaik, dan jika kuota habis / API key kedaluwarsa / offline langsung{" "}
          <strong>beralih ke Ollama AI Offline</strong>. Tombol Simpan API kini langsung
          mengetes &amp; menyambungkan otomatis sampai Connected.
        </p>
      </div>

      {/* Agentic & Context Awareness toggles */}
      <div className="mb-3 grid grid-cols-2 gap-2 rounded-xl border border-indigo-100 bg-indigo-50/50 p-2.5">
        <label className="flex cursor-pointer items-start gap-2 text-[10px] text-slate-700">
          <input
            type="checkbox"
            checked={contextAwareChat}
            onChange={(e) => setContextAwareChat(e.target.checked)}
            className="mt-0.5 rounded border-slate-300 text-indigo-600"
          />
          <span>
            <strong className="block text-slate-800">Konteks PC Real-Time</strong>
            Sertakan profil aktif, RAM, suhu &amp; catatan memori ke chat AI.
          </span>
        </label>
        <label className="flex cursor-pointer items-start gap-2 text-[10px] text-slate-700">
          <input
            type="checkbox"
            checked={agenticToolsEnabled}
            onChange={(e) => setAgenticToolsEnabled(e.target.checked)}
            className="mt-0.5 rounded border-slate-300 text-indigo-600"
          />
          <span>
            <strong className="block text-slate-800">Agentic Tools Aman</strong>
            Izinkan Omni cek status PC, baca clipboard, simpan memori &amp; aksi aman.
          </span>
        </label>
      </div>

      {/* Cloud Providers */}
      <div className="space-y-2">
        {cloudProviderRows.map((row) => (
          <ProviderConfigCard
            key={row.id}
            provider={row.id}
            label={row.label}
            modelLabel={row.modelLabel}
            keyPlaceholder={row.keyPlaceholder}
            presets={row.presets}
            settings={settings}
            modelValue={getModelValue(row.id, {
              openaiModel,
              geminiModel,
              anthropicModel,
              groqModel,
              openRouterModel,
              huggingFaceModel,
            })}
            apiKeyValue={getApiKeyValue(row.id, {
              openaiApiKey,
              geminiApiKey,
              anthropicApiKey,
              groqApiKey,
              openRouterApiKey,
              huggingFaceApiKey,
            })}
            onModelChange={(value) => {
              if (row.id === "openai") setOpenaiModel(value);
              if (row.id === "gemini") setGeminiModel(value);
              if (row.id === "anthropic") setAnthropicModel(value);
              if (row.id === "groq") setGroqModel(value);
              if (row.id === "openrouter") setOpenRouterModel(value);
              if (row.id === "huggingface") setHuggingFaceModel(value);
            }}
            onApiKeyChange={(value) => {
              if (row.id === "openai") setOpenaiApiKey(value);
              if (row.id === "gemini") setGeminiApiKey(value);
              if (row.id === "anthropic") setAnthropicApiKey(value);
              if (row.id === "groq") setGroqApiKey(value);
              if (row.id === "openrouter") setOpenRouterApiKey(value);
              if (row.id === "huggingface") setHuggingFaceApiKey(value);
            }}
            onSave={() => handleSaveProvider(row.id)}
            onRemove={() => handleRemove(row.id)}
            onTest={() => handleTest(row.id)}
            disabled={Boolean(isBusy)}
            busy={isBusy === row.id}
          />
        ))}

        {/* Local Ollama Card (Offline / Private / Free) */}
        <div className="rounded-xl border border-emerald-200/80 bg-white p-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-[11px] font-semibold text-slate-800">
                Ollama AI Offline (Lokal · Gratis · Tanpa API Key)
              </p>
              <p className="text-[10px] text-slate-500">
                {ollamaLocal?.running
                  ? `Aktif · ${ollamaLocal.models.length} model lokal siap dipakai offline`
                  : ollamaLocal?.installed
                    ? `Terpasang (${ollamaLocal.models.length} model di disk) · Server belum menyala`
                    : ollamaStatus?.status === "connected"
                      ? `Connected${ollamaStatus.latencyMs ? ` - ${ollamaStatus.latencyMs} ms` : ""}`
                      : "Belum terdeteksi — pasang Ollama untuk AI offline"}
              </p>
            </div>
            <label className="flex cursor-pointer items-center gap-1.5 text-[10px] font-semibold text-emerald-700">
              <input
                type="checkbox"
                checked={ollamaEnabled}
                onChange={(e) => setOllamaEnabled(e.target.checked)}
                className="rounded border-slate-300 text-emerald-600"
              />
              Aktif
            </label>
          </div>

          <div className="mt-2 grid grid-cols-2 gap-2">
            <label className="text-[10px] font-medium text-slate-600">
              Model Ollama
              <input
                value={ollamaModel}
                onChange={(e) => setOllamaModel(e.target.value)}
                placeholder="qwen3.5:4b"
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-800 outline-none focus:border-emerald-400"
              />
            </label>
            <label className="text-[10px] font-medium text-slate-600">
              Base URL
              <input
                value={ollamaBaseUrl}
                onChange={(e) => setOllamaBaseUrl(e.target.value)}
                placeholder="http://127.0.0.1:11434"
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-800 outline-none focus:border-emerald-400"
              />
            </label>
          </div>

          {ollamaLocal && ollamaLocal.models.length > 0 && (
            <div className="mt-2">
              <p className="text-[9px] font-semibold text-emerald-700">
                Model terdeteksi di laptop Anda (klik untuk memilih):
              </p>
              <div className="mt-1 flex flex-wrap gap-1">
                {ollamaLocal.models.map((modelName) => (
                  <button
                    key={modelName}
                    type="button"
                    onClick={() => setOllamaModel(modelName)}
                    className={`rounded-md px-1.5 py-0.5 text-[9px] font-semibold transition ${
                      ollamaModel === modelName
                        ? "bg-emerald-600 text-white"
                        : "bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
                    }`}
                  >
                    {modelName}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="mt-1.5 flex flex-wrap gap-1">
            {ollamaPresets
              .filter((preset) => !(ollamaLocal?.models ?? []).includes(preset))
              .map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setOllamaModel(preset)}
                  className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[9px] font-medium text-slate-600 hover:bg-emerald-100 hover:text-emerald-800"
                >
                  {preset}
                </button>
              ))}
          </div>

          <div className="mt-2 grid grid-cols-3 gap-1.5">
            <SmallActionButton
              disabled={Boolean(isBusy) || ollamaBusy}
              onClick={() => void refreshOllamaLocal(ollamaBaseUrl)}
            >
              {ollamaBusy ? "..." : "Deteksi"}
            </SmallActionButton>
            {ollamaLocal?.installed && !ollamaLocal.running ? (
              <button
                type="button"
                disabled={Boolean(isBusy) || ollamaBusy}
                onClick={() => void handleStartOllama()}
                className="rounded-lg bg-emerald-600 px-2 py-1.5 text-[10px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                Jalankan
              </button>
            ) : (
              <SmallActionButton
                disabled={Boolean(isBusy) || ollamaBusy}
                onClick={() => handleTest("ollama")}
              >
                Test Lokal
              </SmallActionButton>
            )}
            <SmallActionButton
              disabled={Boolean(isBusy) || ollamaBusy}
              onClick={() => handleSaveProvider("ollama")}
            >
              {isBusy === "ollama" ? "..." : "Simpan"}
            </SmallActionButton>
          </div>
        </div>
      </div>

      <div className="mt-3 flex items-center justify-between gap-3">
        <span className="text-[10px] text-slate-500">{status}</span>
        <button
          type="button"
          disabled={Boolean(isBusy)}
          onClick={handleSave}
          className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white disabled:opacity-60"
        >
          {isBusy === "save" ? "Menyimpan..." : "Simpan Semua"}
        </button>
      </div>
    </section>
  );
}

function ProviderConfigCard({
  provider,
  label,
  modelLabel,
  keyPlaceholder,
  presets,
  settings,
  modelValue,
  apiKeyValue,
  onModelChange,
  onApiKeyChange,
  onSave,
  onRemove,
  onTest,
  disabled,
  busy,
}: {
  provider: Exclude<AiProvider, "ollama">;
  label: string;
  modelLabel: string;
  keyPlaceholder: string;
  presets: string[];
  settings: VisionSettings;
  modelValue: string;
  apiKeyValue: string;
  onModelChange: (value: string) => void;
  onApiKeyChange: (value: string) => void;
  onSave: () => void;
  onRemove: () => void;
  onTest: () => void;
  disabled: boolean;
  busy: boolean;
}) {
  const connection = settings.providerStatus[provider];
  const hasKey =
    provider === "openai"
      ? settings.hasOpenaiApiKey
      : provider === "gemini"
        ? settings.hasGeminiApiKey
        : provider === "anthropic"
          ? settings.hasAnthropicApiKey
          : provider === "groq"
            ? settings.hasGroqApiKey
            : provider === "openrouter"
              ? settings.hasOpenRouterApiKey
              : settings.hasHuggingFaceApiKey;
  const maskedKey =
    provider === "openai"
      ? settings.maskedOpenaiApiKey
      : provider === "gemini"
        ? settings.maskedGeminiApiKey
        : provider === "anthropic"
          ? settings.maskedAnthropicApiKey
          : provider === "groq"
            ? settings.maskedGroqApiKey
            : provider === "openrouter"
              ? settings.maskedOpenRouterApiKey
              : settings.maskedHuggingFaceApiKey;

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold text-slate-800">{label}</p>
          <p
            className="truncate text-[10px] text-slate-500"
            title={connection?.message || undefined}
          >
            {formatProviderStatus(connection?.status, hasKey, connection?.message)}
            {connection?.latencyMs ? ` - ${connection.latencyMs} ms` : ""}
          </p>
        </div>
        <span
          className={`rounded-full px-2 py-0.5 text-[9px] font-semibold ${statusClass(connection?.status, hasKey)}`}
        >
          {connection?.status === "connected"
            ? "Connected"
            : connection?.status === "quota_exceeded"
              ? "Limit Habis"
              : connection?.status === "invalid_api_key"
                ? "Key Bermasalah"
                : hasKey
                  ? "Saved"
                  : "Offline"}
        </span>
      </div>

      <div className="mt-2 grid grid-cols-2 gap-2">
        <label className="text-[10px] font-medium text-slate-600">
          {modelLabel}
          <input
            value={modelValue}
            onChange={(event) => onModelChange(event.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-800 outline-none focus:border-indigo-400"
          />
        </label>
        <label className="text-[10px] font-medium text-slate-600">
          API key
          <input
            type="password"
            value={apiKeyValue}
            onChange={(event) => onApiKeyChange(event.target.value)}
            placeholder={hasKey ? maskedKey : keyPlaceholder}
            autoComplete="off"
            className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-800 outline-none focus:border-indigo-400"
          />
        </label>
      </div>

      <div className="mt-1.5 flex flex-wrap gap-1">
        {presets.map((preset) => (
          <button
            key={preset}
            type="button"
            onClick={() => onModelChange(preset)}
            className={`rounded-md px-1.5 py-0.5 text-[9px] font-medium transition ${
              modelValue === preset
                ? "bg-indigo-100 text-indigo-700"
                : "bg-slate-100 text-slate-600 hover:bg-indigo-50 hover:text-indigo-700"
            }`}
          >
            {preset}
          </button>
        ))}
      </div>

      <div className="mt-2 grid grid-cols-3 gap-1.5">
        <SmallActionButton disabled={disabled} onClick={onSave}>
          {busy ? "Menghubungkan..." : "Simpan & Tes"}
        </SmallActionButton>
        <SmallActionButton disabled={disabled || !hasKey} onClick={onTest}>
          Test Ulang
        </SmallActionButton>
        <SmallActionButton disabled={disabled || !hasKey} onClick={onRemove}>
          Hapus API
        </SmallActionButton>
      </div>
    </div>
  );
}

function SmallActionButton({
  disabled,
  onClick,
  children,
}: {
  disabled: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
    >
      {children}
    </button>
  );
}

function getModelValue(
  provider: Exclude<AiProvider, "ollama">,
  models: {
    openaiModel: string;
    geminiModel: string;
    anthropicModel: string;
    groqModel: string;
    openRouterModel: string;
    huggingFaceModel: string;
  },
) {
  if (provider === "openai") return models.openaiModel;
  if (provider === "gemini") return models.geminiModel;
  if (provider === "anthropic") return models.anthropicModel;
  if (provider === "groq") return models.groqModel;
  if (provider === "openrouter") return models.openRouterModel;
  return models.huggingFaceModel;
}

function getApiKeyValue(
  provider: Exclude<AiProvider, "ollama">,
  keys: {
    openaiApiKey: string;
    geminiApiKey: string;
    anthropicApiKey: string;
    groqApiKey: string;
    openRouterApiKey: string;
    huggingFaceApiKey: string;
  },
) {
  if (provider === "openai") return keys.openaiApiKey;
  if (provider === "gemini") return keys.geminiApiKey;
  if (provider === "anthropic") return keys.anthropicApiKey;
  if (provider === "groq") return keys.groqApiKey;
  if (provider === "openrouter") return keys.openRouterApiKey;
  return keys.huggingFaceApiKey;
}

function formatProvider(provider: AiProvider) {
  if (provider === "openai") return "OpenAI";
  if (provider === "gemini") return "Gemini";
  if (provider === "anthropic") return "Claude";
  if (provider === "groq") return "Groq";
  if (provider === "openrouter") return "OpenRouter";
  if (provider === "ollama") return "Ollama Lokal";
  return "HuggingFace";
}

function formatProviderStatus(
  status: VisionSettings["providerStatus"][AiProvider]["status"] | undefined,
  hasKey: boolean,
  detailMessage?: string,
) {
  if (!hasKey) return "AI Offline - Provider belum dikonfigurasi";
  if (status === "connected") return "Connected · Siap dipakai";
  if (status === "invalid_api_key")
    return "API Key salah / kedaluwarsa (Auto → Ollama)";
  if (status === "quota_exceeded")
    return "Limit / kuota habis (Auto → Ollama)";
  if (status === "timeout") return "Timeout (Auto → Ollama)";
  if (status === "model_not_available") return "Model tidak tersedia (klik Test Ulang)";
  if (status === "request_failed") {
    if (detailMessage && /high demand|503|overloaded/i.test(detailMessage)) {
      return "Server model penuh (503) · klik Test Ulang";
    }
    return detailMessage ? detailMessage.slice(0, 72) : "API error (Auto → Ollama)";
  }
  return "API tersimpan - klik Simpan & Tes untuk konek";
}

function statusClass(
  status: VisionSettings["providerStatus"][AiProvider]["status"] | undefined,
  hasKey: boolean,
) {
  if (status === "connected") return "bg-emerald-50 text-emerald-600";
  if (!hasKey) return "bg-slate-100 text-slate-500";
  if (
    status === "invalid_api_key" ||
    status === "quota_exceeded" ||
    status === "timeout" ||
    status === "model_not_available" ||
    status === "request_failed"
  ) {
    return "bg-red-50 text-red-600";
  }
  return "bg-amber-50 text-amber-600";
}

function formatTestResult(result: ProviderTestResult) {
  const latency = result.latencyMs ? ` (${result.latencyMs} ms)` : "";
  if (result.ok) return `Connected${latency}`;
  if (result.status === "invalid_api_key") return `Invalid API Key${latency}`;
  if (result.status === "timeout") return `Timeout${latency}`;
  if (result.status === "model_not_available") {
    return `${result.message}${latency}`;
  }
  if (result.status === "quota_exceeded") return `Quota exceeded${latency}`;
  return `${result.message}${latency}`;
}
