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
import { ChatHeader } from "./ChatHeader";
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
      settings.hasHuggingFaceApiKey ||
      settings.ollamaEnabled
      ? "Auto - Provider siap"
      : "AI Offline - Ketik /help atau atur AI";
  }

  const status = settings.providerStatus[provider];
  if (status?.status === "connected") {
    return `${formatProvider(provider)} Connected`;
  }
  if (status?.status === "invalid_api_key") return "API key salah";
  if (status?.status === "quota_exceeded") return "Quota habis";
  if (status?.status === "timeout") return "Timeout";
  if (status?.status === "model_not_available") return "Model not available";

  const hasKey =
    provider === "openai"
      ? settings.hasOpenaiApiKey
      : provider === "gemini"
        ? settings.hasGeminiApiKey
        : provider === "anthropic"
          ? settings.hasAnthropicApiKey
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
  if (provider === "ollama") return "Ollama Lokal";
  return "HuggingFace";
}
