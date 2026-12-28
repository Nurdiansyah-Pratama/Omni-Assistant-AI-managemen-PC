/// <reference types="vite/client" />

import type {
  AiProvider,
  OllamaLocalStatus,
  ProviderTestResult,
  ScreenAnalysis,
  VisionMode,
  VisionSettings,
  VisionSettingsInput,
} from "./types/vision";
import type {
  ChatRequest,
  ChatResponse,
  ChatStreamEvent,
} from "./types/chat";
import type {
  ApprovalActionType,
  AutomationSettings,
  BatteryMode,
  ControlMode,
  CreateScheduledTaskInput,
  FanMode,
  InstalledAppEntry,
  LaptopHealthReport,
  MaintenanceItemId,
  MemoryCleanupResult,
  MyAsusPatch,
  PendingApproval,
  SamsungMode,
  ScheduledTask,
  StartupAppStatus,
  SystemStatus,
  TaskManagerSnapshot,
} from "./types/systemControl";
import type {
  DashboardSnapshot,
  SafetySettings,
} from "./types/dashboard";
import type { MediaDanceState } from "./types/mediaDance";

export interface QuickActionEvent {
  type: "toggle-chat" | "open-chat" | "analyze-screen" | "clipboard-ask";
  payload?: string;
}

export interface VoiceTranscribeResponse {
  ok: boolean;
  text?: string;
  provider?: "gemini" | "openai";
  error?: string;
}

export interface UserMemoryNote {
  id: string;
  note: string;
  createdAt: string;
}

declare global {
  interface Window {
    assistant?: {
      setExpanded: (expanded: boolean) => void;
      close: () => void;
      analyzeScreen: (input?: {
        mode?: VisionMode;
        userPrompt?: string;
      }) => Promise<ScreenAnalysis>;
      getVisionSettings: () => Promise<VisionSettings>;
      saveVisionSettings: (
        input: VisionSettingsInput,
      ) => Promise<VisionSettings>;
      removeProviderApiKey: (
        provider: AiProvider,
      ) => Promise<VisionSettings>;
      testProvider: (provider: AiProvider) => Promise<{
        settings: VisionSettings;
        result: ProviderTestResult;
      }>;
      chat: (input: ChatRequest) => Promise<ChatResponse>;
      chatStream: (input: ChatRequest) => Promise<ChatResponse>;
      abortChat: () => void;
      onChatStreamEvent: (
        callback: (event: ChatStreamEvent) => void,
      ) => () => void;
      onQuickAction: (
        callback: (action: QuickActionEvent) => void,
      ) => () => void;
      transcribeAudio: (input: {
        audioBase64: string;
        mimeType?: string;
      }) => Promise<VoiceTranscribeResponse>;
      readClipboard: () => Promise<string>;
      getMemoryNotes: () => Promise<UserMemoryNote[]>;
      addMemoryNote: (
        note: string,
      ) => Promise<{ ok: boolean; note?: string; reason?: string }>;
      removeMemoryNote: (id: string) => Promise<unknown>;
      getSystemStatus: () => Promise<SystemStatus>;
      getAutomationSettings: () => Promise<AutomationSettings>;
      freeUpMemory: () => Promise<MemoryCleanupResult>;
      saveAutomationSettings: (
        input: AutomationSettings,
      ) => Promise<AutomationSettings>;
      setFanMode: (mode: FanMode) => Promise<void>;
      setControlMode?: (
        mode: ControlMode,
        target?: "all" | "fan" | "battery",
      ) => Promise<string>;
      updateMyAsusControls?: (patch: MyAsusPatch) => Promise<string>;
      onSystemStateChanged?: (callback: () => void) => () => void;
      setBatteryMode: (mode: BatteryMode) => Promise<void>;
      setBatteryLimit?: (limit: number) => Promise<string>;
      setAutoRefreshRate?: (enabled: boolean) => Promise<string>;
      restoreAutoControl: (
        target?: "all" | "fan" | "battery",
      ) => Promise<{ message: string }>;
      openMyAsus: () => Promise<void>;
      openGHelper: () => Promise<string>;
      syncGHelper: () => Promise<{
        message: string;
        fanMode: FanMode;
        batteryMode: BatteryMode;
      }>;
      setDisplayRefreshRate: (hz: number) => Promise<{
        changed: boolean;
        currentHz: number;
        supportedHz: number[];
        message: string;
      }>;
      openAiStudioCamera: () => Promise<string>;
      setSamsungMode: (mode: SamsungMode) => Promise<void>;
      openSamsungMagician: () => Promise<void>;
      getDashboardSnapshot: () => Promise<DashboardSnapshot>;
      updateDashboardSafety: (
        input: Partial<SafetySettings>,
      ) => Promise<SafetySettings>;
      setManualProfile: (
        profileName: string | null,
      ) => Promise<DashboardSnapshot>;
      updateDashboardPreference: (input: {
        key: string;
        value: unknown;
      }) => Promise<unknown>;
      forgetMemory: () => Promise<unknown>;
      exportMemory: () => Promise<string | null>;
      importMemory: () => Promise<string | null>;
      listScheduledTasks: () => Promise<ScheduledTask[]>;
      createScheduledTask: (
        input: CreateScheduledTaskInput,
      ) => Promise<ScheduledTask>;
      toggleScheduledTask: (input: {
        id: string;
        enabled: boolean;
      }) => Promise<ScheduledTask | null>;
      deleteScheduledTask: (idOrAll: string) => Promise<{
        removed: number;
        remaining: ScheduledTask[];
      }>;
      onTaskNotice: (
        callback: (notice: {
          id: string;
          taskId: string;
          message: string;
          createdAt: string;
        }) => void,
      ) => () => void;
      getTaskManagerSnapshot: (force?: boolean) => Promise<TaskManagerSnapshot>;
      listInstalledApps: (query?: string) => Promise<InstalledAppEntry[]>;
      openPcManager: () => Promise<string>;
      openCustomTool?: (toolId: string) => Promise<string>;
      openTaskManager: () => Promise<string>;
      runPcBoost: (openUi?: boolean) => Promise<string>;
      listPendingApprovals: () => Promise<PendingApproval[]>;
      requestApproval: (input: {
        actionType: ApprovalActionType;
        title: string;
        target: string;
        reason: string;
        risk: "low" | "medium" | "high";
        viaPcManager?: boolean;
        payload: Record<string, unknown>;
      }) => Promise<PendingApproval>;
      approveAction: (id: string) => Promise<PendingApproval | null>;
      rejectAction: (id: string) => Promise<PendingApproval | null>;
      onApprovalsChanged: (
        callback: (items: PendingApproval[]) => void,
      ) => () => void;
      getLaptopHealthReport: (force?: boolean) => Promise<LaptopHealthReport>;
      markMaintenanceDone: (input: {
        itemId: MaintenanceItemId;
        note?: string;
      }) => Promise<LaptopHealthReport>;
      detectOllama: (baseUrl?: string) => Promise<OllamaLocalStatus>;
      startOllama: (baseUrl?: string) => Promise<OllamaLocalStatus>;
      getStartupStatus: () => Promise<StartupAppStatus>;
      setStartupEnabled: (enabled: boolean) => Promise<StartupAppStatus>;
      openStartupSettings: () => Promise<void>;
      getMediaDanceState?: () => Promise<MediaDanceState>;
      setMusicDanceEnabled?: (enabled: boolean) => Promise<MediaDanceState>;
      onMediaDanceChanged?: (
        callback: (state: MediaDanceState) => void,
      ) => () => void;
    };
  }
}

export {};
