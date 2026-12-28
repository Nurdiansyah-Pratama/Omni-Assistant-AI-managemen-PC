import { lazy, Suspense, useState } from "react";
import type { ChatMessage } from "../../types/chat";
import type { AssistantTheme } from "../../types/assistantTheme";
import type { AssistantCharacterId } from "../../config/assistantCharacters";
import type {
  AiProvider,
  ProviderTestResult,
  VisionMode,
  VisionSettings,
  VisionSettingsInput,
} from "../../types/vision";
import { ScreenAnalysisControls } from "../vision/ScreenAnalysisControls";
import { ApprovalBanner } from "../system/ApprovalBanner";
import { ChatHeader, type SystemModeIndicator } from "./ChatHeader";
import { ChatInput } from "./ChatInput";
import { MessageList } from "./MessageList";

const CharacterPickerPanel = lazy(() =>
  import("../assistant/CharacterPickerPanel").then((m) => ({
    default: m.CharacterPickerPanel,
  })),
);
const VisionSettingsPanel = lazy(() =>
  import("../vision/VisionSettingsPanel").then((m) => ({
    default: m.VisionSettingsPanel,
  })),
);
const SystemControlPanel = lazy(() =>
  import("../system/SystemControlPanel").then((m) => ({
    default: m.SystemControlPanel,
  })),
);
const DashboardPanel = lazy(() =>
  import("../dashboard_ui/DashboardPanel").then((m) => ({
    default: m.DashboardPanel,
  })),
);
import type {
  AutomationSettings,
  BatteryMode,
  FanMode,
  PendingApproval,
  SamsungMode,
  SystemStatus,
} from "../../types/systemControl";
import type { SafetySettings, DashboardSnapshot } from "../../types/dashboard";
import type { MediaDanceState } from "../../types/mediaDance";

interface ChatPanelProps {
  messages: ChatMessage[];
  isReplying: boolean;
  autoSpeak: boolean;
  speakingMessageId: string | null;
  onToggleAutoSpeak: () => void;
  onSpeakMessage: (messageId: string, content: string) => void;
  onStopGenerating: () => void;
  onClearChat: () => void;
  onSend: (content: string, mode: VisionMode, focus?: string) => void;
  onClose: () => void;
  onQuit: () => void;
  theme: AssistantTheme;
  selectedThemeId: string;
  onSelectTheme: (themeId: string) => void;
  selectedCharacterId: AssistantCharacterId;
  characterName: string;
  onSelectCharacter: (characterId: AssistantCharacterId) => void;
  mediaDance: MediaDanceState;
  onToggleMusicDance: (enabled: boolean) => void;
  visionSettings: VisionSettings;
  isVisionConfigured: boolean;
  isAnalyzingScreen: boolean;
  onAnalyzeScreen: (mode: VisionMode, prompt?: string) => void;
  onSaveVisionSettings: (
    input: VisionSettingsInput,
  ) => Promise<VisionSettings>;
  onRemoveProviderApiKey: (provider: AiProvider) => Promise<VisionSettings>;
  onTestProvider: (
    provider: AiProvider,
  ) => Promise<ProviderTestResult | null>;
  systemStatus: SystemStatus | null;
  automationSettings: AutomationSettings;
  isSystemBusy: boolean;
  systemError: string;
  onSaveAutomationSettings: (settings: AutomationSettings) => void;
  onSetFanMode: (mode: FanMode) => void;
  onSetBatteryMode: (mode: BatteryMode) => void;
  onFreeUpMemory: () => void;
  onOpenMyAsus: () => void;
  onSetSamsungMode: (mode: SamsungMode) => void;
  onOpenSamsungMagician: () => void;
  onRefreshSystemState: () => void;
  dashboardSnapshot: DashboardSnapshot | null;
  dashboardError: string;
  isDashboardBusy: boolean;
  onUpdateDashboardSafety: (input: Partial<SafetySettings>) => void;
  onSetManualProfile: (profileName: string | null) => void;
  onExportMemory: () => void;
  onImportMemory: () => void;
  onForgetMemory: () => void;
  pendingApprovals: PendingApproval[];
  onApproveAction: (id: string) => Promise<void>;
  onRejectAction: (id: string) => Promise<void>;
}

export function ChatPanel({
  messages,
  isReplying,
  autoSpeak,
  speakingMessageId,
  onToggleAutoSpeak,
  onSpeakMessage,
  onStopGenerating,
  onClearChat,
  onSend,
  onClose,
  onQuit,
  theme,
  selectedThemeId,
  onSelectTheme,
  selectedCharacterId,
  characterName,
  onSelectCharacter,
  mediaDance,
  onToggleMusicDance,
  visionSettings,
  isVisionConfigured,
  isAnalyzingScreen,
  onAnalyzeScreen,
  onSaveVisionSettings,
  onRemoveProviderApiKey,
  onTestProvider,
  systemStatus,
  automationSettings,
  isSystemBusy,
  systemError,
  onSaveAutomationSettings,
  onSetFanMode,
  onSetBatteryMode,
  onFreeUpMemory,
  onOpenMyAsus,
  onSetSamsungMode,
  onOpenSamsungMagician,
  onRefreshSystemState,
  dashboardSnapshot,
  dashboardError,
  isDashboardBusy,
  onUpdateDashboardSafety,
  onSetManualProfile,
  onExportMemory,
  onImportMemory,
  onForgetMemory,
  pendingApprovals,
  onApproveAction,
  onRejectAction,
}: ChatPanelProps) {
  const [showCharacterPicker, setShowCharacterPicker] = useState(false);
  const [showVisionSettings, setShowVisionSettings] = useState(false);
  const [showSystemControl, setShowSystemControl] = useState(false);
  const [showDashboard, setShowDashboard] = useState(false);
  const [chatMode, setChatMode] = useState<VisionMode>("general");
  const [analysisFocus, setAnalysisFocus] = useState("");
  const systemMode = getSystemModeIndicator(systemStatus, dashboardSnapshot);

  return (
    <div className="flex h-full w-full flex-col overflow-hidden rounded-3xl border border-slate-200/90 bg-white/95 shadow-panel">
      <ChatHeader
        onClose={onClose}
        onQuit={onQuit}
        theme={theme}
        characterId={selectedCharacterId}
        characterName={characterName}
        selectedThemeId={selectedThemeId}
        onSelectTheme={onSelectTheme}
        onToggleCharacterPicker={() => {
          setShowCharacterPicker((current) => !current);
          setShowVisionSettings(false);
          setShowSystemControl(false);
          setShowDashboard(false);
        }}
        onToggleSettings={() => {
          setShowVisionSettings((current) => !current);
          setShowCharacterPicker(false);
          setShowSystemControl(false);
          setShowDashboard(false);
        }}
        onToggleSystem={() => {
          setShowSystemControl((current) => !current);
          setShowCharacterPicker(false);
          setShowVisionSettings(false);
          setShowDashboard(false);
        }}
        onToggleDashboard={() => {
          setShowDashboard((current) => !current);
          setShowCharacterPicker(false);
          setShowSystemControl(false);
          setShowVisionSettings(false);
        }}
        visionProvider={visionSettings.provider}
        isVisionConfigured={isVisionConfigured}
        visionStatusText={getVisionStatusText(visionSettings)}
        systemMode={systemMode}
        onClickSystemMode={() => {
          if (systemMode.kind === "profile" || systemMode.kind === "paused") {
            setShowDashboard(true);
            setShowSystemControl(false);
          } else {
            setShowSystemControl(true);
            setShowDashboard(false);
          }
          setShowCharacterPicker(false);
          setShowVisionSettings(false);
        }}
        autoSpeak={autoSpeak}
        onToggleAutoSpeak={onToggleAutoSpeak}
        onClearChat={onClearChat}
      />
      <Suspense fallback={null}>
        {showCharacterPicker && (
          <CharacterPickerPanel
            selectedCharacterId={selectedCharacterId}
            onSelectCharacter={onSelectCharacter}
            theme={theme}
            selectedThemeId={selectedThemeId}
            onSelectTheme={onSelectTheme}
            mediaDance={mediaDance}
            onToggleMusicDance={onToggleMusicDance}
            onClose={() => setShowCharacterPicker(false)}
          />
        )}
        {showVisionSettings && (
          <VisionSettingsPanel
            settings={visionSettings}
            onSave={onSaveVisionSettings}
            onRemoveApiKey={onRemoveProviderApiKey}
            onTestProvider={onTestProvider}
            onClose={() => setShowVisionSettings(false)}
          />
        )}
        {showSystemControl && (
          <SystemControlPanel
            status={systemStatus}
            settings={automationSettings}
            isBusy={isSystemBusy}
            error={systemError}
            onSaveSettings={onSaveAutomationSettings}
            onSetFanMode={onSetFanMode}
            onSetBatteryMode={onSetBatteryMode}
            onFreeUpMemory={onFreeUpMemory}
            onOpenMyAsus={onOpenMyAsus}
            onSetSamsungMode={onSetSamsungMode}
            onOpenSamsungMagician={onOpenSamsungMagician}
            onSystemChanged={onRefreshSystemState}
            onClose={() => setShowSystemControl(false)}
          />
        )}
        {showDashboard && (
          <DashboardPanel
            snapshot={dashboardSnapshot}
            error={dashboardError}
            isBusy={isDashboardBusy}
            onUpdateSafety={onUpdateDashboardSafety}
            onSetManualProfile={onSetManualProfile}
            onExportMemory={onExportMemory}
            onImportMemory={onImportMemory}
            onForgetMemory={onForgetMemory}
            onClose={() => setShowDashboard(false)}
          />
        )}
      </Suspense>
      <ApprovalBanner
        approvals={pendingApprovals}
        onApprove={onApproveAction}
        onReject={onRejectAction}
      />
      <MessageList
        messages={messages}
        isReplying={isReplying}
        speakingMessageId={speakingMessageId}
        onSpeakMessage={onSpeakMessage}
        onQuickPrompt={(prompt) => onSend(prompt, chatMode, analysisFocus)}
      />
      <ScreenAnalysisControls
        provider={visionSettings.provider}
        isConfigured={isVisionConfigured}
        isAnalyzing={isAnalyzingScreen}
        onAnalyze={onAnalyzeScreen}
        onOpenSettings={() => {
          setShowVisionSettings(true);
          setShowCharacterPicker(false);
          setShowSystemControl(false);
          setShowDashboard(false);
        }}
        mode={chatMode}
        focus={analysisFocus}
        onModeChange={setChatMode}
        onFocusChange={setAnalysisFocus}
      />
      <ChatInput
        disabled={isReplying}
        onSend={(content) => onSend(content, chatMode, analysisFocus)}
        onStop={onStopGenerating}
      />
    </div>
  );
}

function getVisionStatusText(settings: VisionSettings) {
  const allProviders: AiProvider[] = [
    "openai",
    "gemini",
    "anthropic",
    "ollama",
    "huggingface",
  ];
  const provider =
    settings.provider === "auto"
      ? allProviders.find(
          (item) => settings.providerStatus[item]?.status === "connected",
        ) ?? "auto"
      : settings.provider;

  if (provider === "auto") {
    return settings.hasOpenaiApiKey ||
      settings.hasGeminiApiKey ||
      settings.hasAnthropicApiKey ||
      settings.hasGroqApiKey ||
      settings.hasOpenRouterApiKey ||
      settings.hasHuggingFaceApiKey ||
      settings.ollamaEnabled
      ? settings.ollamaEnabled
        ? "Auto · Siap (fallback Ollama)"
        : "Auto · Provider siap"
      : "AI Offline - Ketik /help atau atur AI";
  }

  const status = settings.providerStatus[provider];
  if (status?.status === "connected") {
    return settings.provider === "auto"
      ? `Auto · ${formatProvider(provider)} Connected`
      : `${formatProvider(provider)} Connected`;
  }
  if (status?.status === "invalid_api_key") return "API key salah / kedaluwarsa";
  if (status?.status === "quota_exceeded") return "Kuota habis";
  if (status?.status === "timeout") return "Timeout";
  if (status?.status === "model_not_available") return "Model tidak tersedia";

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
              : provider === "ollama"
                ? true
                : settings.hasHuggingFaceApiKey;

  return hasKey
    ? `${formatProvider(provider)} siap - Test API disarankan`
    : "AI Offline - Provider belum dikonfigurasi";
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

function getSystemModeIndicator(
  status: SystemStatus | null,
  dashboard: DashboardSnapshot | null,
): SystemModeIndicator {
  const fanManual = (status?.fanControlMode ?? status?.controlMode) === "manual";
  const batManual =
    (status?.batteryControlMode ?? status?.controlMode) === "manual";

  if (fanManual && batManual) {
    return {
      kind: "chat",
      label: "Manual: Kipas & Batre",
      tooltip:
        "Mode Kipas & Mode Baterai sama-sama Manual (sinkron 2-arah dengan G-Helper). Klik untuk ubah ke Otomatis.",
    };
  }
  if (fanManual || batManual) {
    const label = fanManual ? "Kipas: Manual · Batre: Auto" : "Kipas: Auto · Batre: Manual";
    return {
      kind: "chat",
      label,
      tooltip: `${label} (sinkron 2-arah dengan G-Helper). Klik untuk mengatur mode Kipas & Baterai.`,
    };
  }

  const fanOverride = status?.activeOverrides?.fan ?? null;
  const batOverride = status?.activeOverrides?.battery ?? null;
  const pendingBatteryRule = status?.pendingBatteryRule ?? null;

  if (fanOverride || batOverride || pendingBatteryRule) {
    const parts: string[] = [];
    if (fanOverride) {
      const fanLabel =
        fanOverride.mode === "performance"
          ? "Performance"
          : fanOverride.mode === "whisper"
            ? "Whisper"
            : "Standard";
      parts.push(
        `Kipas ${fanLabel} (~${fanOverride.remainingMinutes} mnt)`,
      );
    }
    if (batOverride) {
      const batLabel =
        batOverride.mode === "full"
          ? "Full 100%"
          : batOverride.mode === "lifespan"
            ? "Lifespan 60%"
            : "Balanced 80%";
      parts.push(`Baterai ${batLabel} (~${batOverride.remainingMinutes} mnt)`);
    }
    if (pendingBatteryRule) {
      parts.push(`Menunggu target baterai ${pendingBatteryRule.threshold}%`);
    }
    const isFromChat =
      fanOverride?.source === "chat" ||
      batOverride?.source === "chat" ||
      Boolean(pendingBatteryRule);
    return {
      kind: "chat",
      label:
        pendingBatteryRule && !fanOverride && !batOverride
          ? `Target Baterai ${pendingBatteryRule.threshold}%`
          : isFromChat
            ? "Sesuai Request Chat"
            : "Mode Manual",
      tooltip: `${isFromChat ? "Berjalan sesuai request chat" : "Berjalan sesuai pengaturan manual"}: ${parts.join(" · ")}. Klik untuk lihat atau kembalikan otomatis.`,
    };
  }

  const manualProfile =
    dashboard?.manualProfile?.trim() ||
    (dashboard?.safety?.manualOverride
      ? dashboard?.profile?.activeProfile?.name?.trim()
      : "") ||
    "";
  if (manualProfile) {
    return {
      kind: "profile",
      label: `Profil: ${manualProfile}`,
      tooltip: `Berjalan dalam manual profile "${manualProfile}". Klik untuk ubah atau kembali ke mode otomatis.`,
    };
  }

  if (dashboard?.safety?.paused) {
    return {
      kind: "paused",
      label: "Sistem: Pause",
      tooltip: "Otomatisasi sedang di-pause di Dashboard. Klik untuk mengaktifkan kembali.",
    };
  }

  const activeAutoProfile = dashboard?.profile?.activeProfile?.name;
  return {
    kind: "auto",
    label: "Sistem: Otomatis",
    tooltip: activeAutoProfile
      ? `Berjalan otomatis menyesuaikan kondisi laptop (deteksi: ${activeAutoProfile}). Klik untuk buka panel PC.`
      : "Berjalan otomatis menyesuaikan suhu, baterai & beban kerja laptop. Klik untuk buka panel PC.",
  };
}
