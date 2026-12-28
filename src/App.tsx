import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { AssistantCharacter } from "./components/assistant/AssistantCharacter";
import { useChat } from "./hooks/useChat";
import { useAssistantTheme } from "./hooks/useAssistantTheme";
import { useAssistantCharacter } from "./hooks/useAssistantCharacter";
import { useAssistantTips } from "./hooks/useAssistantTips";
import { useVisionSettings } from "./hooks/useVisionSettings";
import type { VisionMode } from "./types/vision";
import type { PendingApproval } from "./types/systemControl";
import { useSystemControl } from "./hooks/useSystemControl";
import { useDashboard } from "./hooks/useDashboard";
import { useMusicDance } from "./hooks/useMusicDance";

const ChatPanel = lazy(() =>
  import("./components/chat/ChatPanel").then((m) => ({ default: m.ChatPanel })),
);

export function App() {
  const [isChatOpen, setIsChatOpen] = useState(false);
  const [pendingApprovals, setPendingApprovals] = useState<PendingApproval[]>(
    [],
  );
  const chat = useChat();
  const assistantTheme = useAssistantTheme();
  const assistantCharacter = useAssistantCharacter();
  const assistantTips = useAssistantTips();
  const visionSettings = useVisionSettings();
  const systemControl = useSystemControl(isChatOpen);
  const dashboard = useDashboard(isChatOpen);
  const { mediaDance, setDanceEnabled } = useMusicDance();
  const lastSystemNotificationId = useRef<string | null>(null);
  const isChatOpenRef = useRef(isChatOpen);
  isChatOpenRef.current = isChatOpen;

  const { analyzeScreen, showNotification } = assistantTips;
  const { sendMessage, addAssistantMessage } = chat;
  const { refresh: refreshSystemControl } = systemControl;
  const { refresh: refreshDashboard } = dashboard;
  const { refresh: refreshVisionSettings } = visionSettings;
  const sendMessageRef = useRef(sendMessage);
  sendMessageRef.current = sendMessage;
  const wasReplyingRef = useRef(false);

  const refreshSystemState = useCallback(() => {
    void refreshSystemControl();
    void refreshDashboard();
    void refreshVisionSettings();
  }, [refreshSystemControl, refreshDashboard, refreshVisionSettings]);

  // Immediately refresh header system status badge whenever a chat command completes
  useEffect(() => {
    if (wasReplyingRef.current && !chat.isReplying) {
      refreshSystemState();
    }
    wasReplyingRef.current = chat.isReplying;
  }, [chat.isReplying, refreshSystemState]);

  const setChatOpen = useCallback((open: boolean) => {
    setIsChatOpen(open);
    window.assistant?.setExpanded(open);
  }, []);

  const handleOpenChat = useCallback(() => {
    setChatOpen(true);
  }, [setChatOpen]);

  const analyzeScreenFromChat = useCallback(
    async (mode: VisionMode = "general", prompt?: string) => {
      try {
        const result = await analyzeScreen(mode, prompt);
        if (result) addAssistantMessage(result.analysis);
      } catch {
        addAssistantMessage(
          "Analisis layar gagal. Periksa API key, model, koneksi internet, dan izin screen capture pada pengaturan AI.",
        );
      }
    },
    [analyzeScreen, addAssistantMessage],
  );

  // Listen to Global Hotkeys & Tray Quick Actions
  useEffect(() => {
    if (!window.assistant?.onQuickAction) return;
    return window.assistant.onQuickAction((action) => {
      if (action.type === "toggle-chat") {
        setChatOpen(!isChatOpenRef.current);
      } else if (action.type === "open-chat") {
        setChatOpen(true);
      } else if (action.type === "analyze-screen") {
        setChatOpen(true);
        void analyzeScreenFromChat("general");
      } else if (action.type === "clipboard-ask") {
        setChatOpen(true);
        const clip = action.payload?.trim();
        if (clip) {
          void sendMessageRef.current(
            `Tolong jelaskan, ringkas, atau bantu saya dengan isi clipboard ini:\n\n${clip}`,
            "general",
          );
        } else {
          addAssistantMessage(
            "Clipboard saat ini kosong. Salin teks terlebih dahulu lalu tekan `Ctrl+Shift+V`.",
          );
        }
      }
    });
  }, [analyzeScreenFromChat, addAssistantMessage, setChatOpen]);

  useEffect(() => {
    if (!window.assistant?.listPendingApprovals) return;
    void window.assistant.listPendingApprovals().then((items) => {
      setPendingApprovals((prev) =>
        prev.length === 0 && items.length === 0 ? prev : items,
      );
    });
    if (!window.assistant.onApprovalsChanged) return;
    return window.assistant.onApprovalsChanged((items) => {
      setPendingApprovals(items);
      const hasPending = items.some((i) => i.status === "pending");
      if (hasPending && !isChatOpenRef.current) {
        showNotification(
          "🛡️ Omni butuh izin Anda sebelum menjalankan aksi sistem. Klik untuk tinjau.",
        );
      }
    });
  }, [showNotification]);

  const handleApproveAction = useCallback(
    async (id: string) => {
      if (!window.assistant?.approveAction) return;
      const resolved = await window.assistant.approveAction(id);
      if (resolved?.resultMessage) {
        addAssistantMessage(
          `${resolved.status === "approved" ? "✅" : "⚠️"} ${resolved.resultMessage}`,
        );
      }
    },
    [addAssistantMessage],
  );

  const handleRejectAction = useCallback(
    async (id: string) => {
      if (!window.assistant?.rejectAction) return;
      const resolved = await window.assistant.rejectAction(id);
      if (resolved?.resultMessage) {
        addAssistantMessage(`🛡️ ${resolved.title}: ${resolved.resultMessage}`);
      }
    },
    [addAssistantMessage],
  );

  useEffect(() => {
    if (!window.assistant?.onTaskNotice) return;
    return window.assistant.onTaskNotice((notice) => {
      showNotification(notice.message);
      addAssistantMessage(notice.message);
    });
  }, [showNotification, addAssistantMessage]);

  useEffect(() => {
    const advisory =
      systemControl.status?.samsungMagician.performanceAdvisory;
    if (
      !advisory ||
      advisory.id === lastSystemNotificationId.current
    ) {
      return;
    }

    lastSystemNotificationId.current = advisory.id;
    showNotification(advisory.message);
    addAssistantMessage(advisory.message);
  }, [
    showNotification,
    addAssistantMessage,
    systemControl.status?.samsungMagician.performanceAdvisory,
  ]);

  return (
    <main className="flex h-screen w-screen items-end justify-end overflow-hidden p-2">
      {isChatOpen ? (
        <Suspense
          fallback={
            <div className="grid h-full w-full place-items-center rounded-3xl border border-white/70 bg-white/95 text-xs text-slate-500 shadow-panel">
              Memuat panel Omni...
            </div>
          }
        >
          <ChatPanel
          messages={chat.messages}
          isReplying={chat.isReplying}
          autoSpeak={chat.autoSpeak}
          speakingMessageId={chat.speakingMessageId}
          onToggleAutoSpeak={() => chat.setAutoSpeak((v) => !v)}
          onSpeakMessage={chat.speakMessage}
          onStopGenerating={chat.stopGenerating}
          onClearChat={chat.clearMessages}
          onSend={chat.sendMessage}
          onClose={() => setChatOpen(false)}
          onQuit={() => window.assistant?.close()}
          theme={assistantTheme.theme}
          selectedThemeId={assistantTheme.themeId}
          onSelectTheme={assistantTheme.selectTheme}
          selectedCharacterId={assistantCharacter.characterId}
          characterName={assistantCharacter.character.name}
          onSelectCharacter={assistantCharacter.selectCharacter}
          mediaDance={mediaDance}
          onToggleMusicDance={setDanceEnabled}
          visionSettings={visionSettings.settings}
          isVisionConfigured={visionSettings.isConfigured}
          isAnalyzingScreen={assistantTips.isAnalyzing}
          onAnalyzeScreen={analyzeScreenFromChat}
          onSaveVisionSettings={visionSettings.save}
          onRemoveProviderApiKey={visionSettings.removeKey}
          onTestProvider={visionSettings.testProvider}
          systemStatus={systemControl.status}
          automationSettings={systemControl.settings}
          isSystemBusy={systemControl.isBusy}
          systemError={systemControl.error}
          onSaveAutomationSettings={systemControl.saveSettings}
          onSetFanMode={systemControl.setFanMode}
          onSetBatteryMode={systemControl.setBatteryMode}
          onFreeUpMemory={systemControl.freeUpMemory}
          onOpenMyAsus={systemControl.openMyAsus}
          onSetSamsungMode={systemControl.setSamsungMode}
          onOpenSamsungMagician={systemControl.openSamsungMagician}
          onRefreshSystemState={refreshSystemState}
          dashboardSnapshot={dashboard.snapshot}
          dashboardError={dashboard.error}
          isDashboardBusy={dashboard.isBusy}
          onUpdateDashboardSafety={dashboard.updateSafety}
          onSetManualProfile={dashboard.setManualProfile}
          onExportMemory={dashboard.exportMemory}
          onImportMemory={dashboard.importMemory}
          onForgetMemory={dashboard.forgetMemory}
          pendingApprovals={pendingApprovals}
          onApproveAction={handleApproveAction}
          onRejectAction={handleRejectAction}
        />
        </Suspense>
      ) : (
        <AssistantCharacter
          onClick={handleOpenChat}
          theme={assistantTheme.theme}
          characterId={assistantCharacter.characterId}
          characterName={assistantCharacter.character.name}
          message={assistantTips.message}
          isAnalyzing={assistantTips.isAnalyzing}
          onAnalyzeScreen={analyzeScreen}
          mediaDance={mediaDance}
        />
      )}
    </main>
  );
}
