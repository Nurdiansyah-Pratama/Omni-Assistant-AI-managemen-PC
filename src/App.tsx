import { useCallback, useEffect, useRef, useState } from "react";
import { AssistantCharacter } from "./components/assistant/AssistantCharacter";
import { ChatPanel } from "./components/chat/ChatPanel";
import { useChat } from "./hooks/useChat";
import { useAssistantTheme } from "./hooks/useAssistantTheme";
import { useAssistantCharacter } from "./hooks/useAssistantCharacter";
import { useAssistantTips } from "./hooks/useAssistantTips";
import { useVisionSettings } from "./hooks/useVisionSettings";
import type { VisionMode } from "./types/vision";
import type { PendingApproval } from "./types/systemControl";
import { useSystemControl } from "./hooks/useSystemControl";
import { useDashboard } from "./hooks/useDashboard";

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
  const lastSystemNotificationId = useRef<string | null>(null);
  const isChatOpenRef = useRef(isChatOpen);
  isChatOpenRef.current = isChatOpen;

  const setChatOpen = useCallback((open: boolean) => {
    setIsChatOpen(open);
    window.assistant?.setExpanded(open);
  }, []);

  const analyzeScreenFromChat = useCallback(
    async (mode: VisionMode = "general", prompt?: string) => {
      try {
        const result = await assistantTips.analyzeScreen(mode, prompt);
        if (result) chat.addAssistantMessage(result.analysis);
      } catch {
        chat.addAssistantMessage(
          "Analisis layar gagal. Periksa API key, model, koneksi internet, dan izin screen capture pada pengaturan AI.",
        );
      }
    },
    [assistantTips, chat],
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
          void chat.sendMessage(
            `Tolong jelaskan, ringkas, atau bantu saya dengan isi clipboard ini:\n\n${clip}`,
            "general",
          );
        } else {
          chat.addAssistantMessage(
            "Clipboard saat ini kosong. Salin teks terlebih dahulu lalu tekan `Ctrl+Shift+V`.",
          );
        }
      }
    });
  }, [analyzeScreenFromChat, chat, setChatOpen]);

  useEffect(() => {
    if (!window.assistant?.listPendingApprovals) return;
    void window.assistant.listPendingApprovals().then(setPendingApprovals);
    if (!window.assistant.onApprovalsChanged) return;
    return window.assistant.onApprovalsChanged((items) => {
      setPendingApprovals(items);
      const hasPending = items.some((i) => i.status === "pending");
      if (hasPending && !isChatOpenRef.current) {
        assistantTips.showNotification(
          "🛡️ Omni butuh izin Anda sebelum menjalankan aksi sistem. Klik untuk tinjau.",
        );
      }
    });
  }, [assistantTips]);

  const handleApproveAction = useCallback(
    async (id: string) => {
      if (!window.assistant?.approveAction) return;
      const resolved = await window.assistant.approveAction(id);
      if (resolved?.resultMessage) {
        chat.addAssistantMessage(
          `${resolved.status === "approved" ? "✅" : "⚠️"} ${resolved.resultMessage}`,
        );
      }
    },
    [chat],
  );

  const handleRejectAction = useCallback(
    async (id: string) => {
      if (!window.assistant?.rejectAction) return;
      const resolved = await window.assistant.rejectAction(id);
      if (resolved?.resultMessage) {
        chat.addAssistantMessage(`🛡️ ${resolved.title}: ${resolved.resultMessage}`);
      }
    },
    [chat],
  );

  useEffect(() => {
    if (!window.assistant?.onTaskNotice) return;
    return window.assistant.onTaskNotice((notice) => {
      assistantTips.showNotification(notice.message);
      chat.addAssistantMessage(notice.message);
    });
  }, [assistantTips, chat]);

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
    assistantTips.showNotification(advisory.message);
    chat.addAssistantMessage(advisory.message);
  }, [
    assistantTips,
    chat,
    systemControl.status?.samsungMagician.performanceAdvisory,
  ]);

  return (
    <main className="flex h-screen w-screen items-end justify-end overflow-hidden p-2">
      {isChatOpen ? (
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
      ) : (
        <AssistantCharacter
          onClick={() => setChatOpen(true)}
          theme={assistantTheme.theme}
          characterId={assistantCharacter.characterId}
          characterName={assistantCharacter.character.name}
          message={assistantTips.message}
          isAnalyzing={assistantTips.isAnalyzing}
          onAnalyzeScreen={assistantTips.analyzeScreen}
        />
      )}
    </main>
  );
}
