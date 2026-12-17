/**
 * Tauri v2 Runtime Bridge (`window.assistant` adapter).
 * Activates ONLY when running inside Tauri v2 (`__TAURI_INTERNALS__` present).
 * Leaves Electron preload (`electron/preload.ts`) 100% untouched!
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { ChatRequest, ChatResponse, ChatStreamEvent } from "./types/chat";
import type {
  AutomationSettings,
  BatteryMode,
  FanMode,
  LaptopHealthReport,
  MemoryCleanupResult,
  SystemStatus,
} from "./types/systemControl";
import type {
  AiProvider,
  OllamaLocalStatus,
  ProviderTestResult,
  ScreenAnalysis,
  VisionMode,
  VisionSettings,
  VisionSettingsInput,
} from "./types/vision";

export function installTauriBridgeIfNeeded() {
  if (typeof window === "undefined") return;
  if (window.assistant) return;
  if (!("__TAURI_INTERNALS__" in window)) return;

  const noopUnsub = () => {};

  // Enable native frameless window dragging for `.drag-region` & `<header>` in Tauri v2
  // (Electron's `-webkit-app-region: drag` is not supported natively in WebView2)
  document.addEventListener("mousedown", (ev) => {
    if (ev.button !== 0) return;
    const target = ev.target as HTMLElement | null;
    if (!target) return;
    if (
      target.closest(
        ".no-drag, button, input, textarea, select, option, a, [role='button']",
      )
    ) {
      return;
    }
    if (target.closest(".drag-region, header")) {
      void getCurrentWindow().startDragging();
    }
  });

  window.assistant = {
    setExpanded: (expanded: boolean) => {
      void invoke("set_expanded", { expanded });
    },
    close: () => {
      void invoke("close_window");
    },

    // --- Fase 1: Native Rust Hardware, ASUS ATKACPI, G-Helper Sync & Display ---
    getSystemStatus: () => invoke<SystemStatus>("get_system_status"),
    getAutomationSettings: () =>
      invoke<AutomationSettings>("get_automation_settings"),
    saveAutomationSettings: (input: AutomationSettings) =>
      invoke<AutomationSettings>("save_automation_settings", { input }),
    freeUpMemory: () => invoke<MemoryCleanupResult>("free_up_memory"),
    setFanMode: (mode: FanMode) => invoke<void>("set_fan_mode", { mode }),
    setBatteryMode: (mode: BatteryMode) =>
      invoke<void>("set_battery_mode", { mode }),
    restoreAutoControl: (target?: "all" | "fan" | "battery") =>
      invoke<{ message: string }>("restore_auto_control", {
        target: target ?? "all",
      }),
    openMyAsus: () => invoke<void>("open_myasus"),
    openGHelper: () => invoke<string>("open_ghelper"),
    syncGHelper: () =>
      invoke<{ message: string; fanMode: FanMode; batteryMode: BatteryMode }>(
        "sync_ghelper",
      ),
    setDisplayRefreshRate: (hz: number) =>
      invoke<{
        changed: boolean;
        currentHz: number;
        supportedHz: number[];
        message: string;
      }>("set_display_refresh_rate", { hz }),
    openAiStudioCamera: () => invoke<string>("open_ai_studio_camera"),
    openTaskManager: () => invoke<string>("open_task_manager"),
    readClipboard: () => invoke<string>("read_clipboard"),
    getMemoryNotes: () => invoke("get_memory_notes"),
    addMemoryNote: (note: string) => invoke("add_memory_note", { note }),
    removeMemoryNote: (id: string) => invoke("remove_memory_note", { id }),
    getLaptopHealthReport: () =>
      invoke<LaptopHealthReport>("get_laptop_health_report"),

    // --- Fase 2: Native Rust 7-Provider Streaming AI Router, DPAPI, Vision & Ollama ---
    getVisionSettings: () => invoke<VisionSettings>("get_vision_settings"),
    saveVisionSettings: (input: VisionSettingsInput) =>
      invoke<VisionSettings>("save_vision_settings", { input }),
    removeProviderApiKey: (provider: AiProvider) =>
      invoke<VisionSettings>("remove_provider_api_key", { provider }),
    testProvider: (provider: AiProvider) =>
      invoke<{ settings: VisionSettings; result: ProviderTestResult }>(
        "test_provider",
        { provider },
      ),
    chat: (input: ChatRequest) => invoke<ChatResponse>("chat_ai", { input }),
    chatStream: (input: ChatRequest) =>
      invoke<ChatResponse>("chat_ai", { input }),
    abortChat: () => {
      void invoke("abort_chat");
    },
    onChatStreamEvent: (callback: (event: ChatStreamEvent) => void) => {
      let unlistenFn: (() => void) | null = null;
      let cancelled = false;
      void listen<ChatStreamEvent>("assistant:chat-stream-event", (ev) => {
        if (!cancelled) callback(ev.payload);
      }).then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlistenFn = fn;
        }
      });
      return () => {
        cancelled = true;
        unlistenFn?.();
      };
    },
    onQuickAction: () => noopUnsub,
    analyzeScreen: (input?: { mode?: VisionMode; userPrompt?: string }) =>
      invoke<ScreenAnalysis>("analyze_screen", { input }),
    detectOllama: (baseUrl?: string) =>
      invoke<OllamaLocalStatus>("detect_ollama", { baseUrl }),
    startOllama: (baseUrl?: string) =>
      invoke<OllamaLocalStatus>("start_ollama", { baseUrl }),

    // --- Fase 3 placeholders (Scheduler, Voice STT, Startup Manager) ---
    transcribeAudio: async () => ({
      ok: false,
      error: "Voice STT akan disambungkan pada Fase 3 Tauri Rust.",
    }),
    setSamsungMode: async () => {},
    openSamsungMagician: async () => {},
    getDashboardSnapshot: async () => {
      const st = await invoke<SystemStatus>("get_system_status").catch(
        () => null,
      );
      const now = new Date().toISOString();
      const activeProfile = {
        name:
          st?.workloadState === "gaming"
            ? "Gaming"
            : st?.workloadState === "heavy"
              ? "Performance"
              : "Auto (Rust Core)",
        activation: {},
        priority: 1,
        fanMode: st?.fanMode ?? ("standard" as const),
        memoryManagement: "safe-trim" as const,
        ssdMode: "balanced" as const,
        relatedApps: st?.topMemoryProcesses.slice(0, 4).map((p) => p.name) ?? [],
        cooldownSeconds: 20,
      };
      return {
        context: {
          activeApp: st?.topMemoryProcesses[0]?.name ?? "",
          activeWindowTitle: st?.workloadSummary ?? "Omni Rust Core",
          runningProcesses: (st?.topMemoryProcesses ?? []).map((p, i) => ({
            name: p.name,
            pid: i,
            memoryMb: p.memoryMb,
          })),
          cpuUsage: Math.round(st?.cpuLoadPercent ?? 0),
          cpuTemp: st?.temperatureCelsius ?? null,
          gpuUsage: st?.gpuLoadPercent ?? null,
          ramUsage: Math.round(st?.memoryUsedPercent ?? 0),
          ssdUsage: st?.samsungMagician.activityPercent ?? null,
          batteryState: st?.onBattery ? "discharging" : "charging",
          isFullscreen: false,
          networkActivityKbps: null,
          detectedActivity: st?.workloadSummary ?? "Omni Rust Core",
          sampledAt: st?.updatedAt ?? now,
        },
        profile: {
          activeProfile,
          candidateProfile: null,
          previousProfile: null,
          changed: false,
          reason:
            st?.lastAction ||
            "Native Rust Core memantau suhu EC ASUS, baterai, RAM, dan G-Helper.",
          reasonDetails: [],
          activeProfileConfidence: 0.95,
          candidateConfidence: 0,
          candidateSince: null,
          profileStabilityScore: 0.95,
          profileLockedUntil: null,
          logs: [],
        },
        manualProfile: null,
        profiles: [activeProfile],
        workflows: [],
        workflowLogs: [],
        actionLogs: st?.lastAction
          ? [
              {
                action: "Omni Rust Core",
                status: "success" as const,
                reason: st.lastAction,
                createdAt: st.updatedAt,
              },
            ]
          : [],
        safety: {
          paused: !(st?.automationEnabled ?? true),
          dryRun: false,
          manualOverride: Boolean(
            st?.activeOverrides?.fan || st?.activeOverrides?.battery,
          ),
          whitelistProcesses: [],
          blacklistedActions: [],
        },
        memoryInsights: {
          topApps: st?.topMemoryProcesses.slice(0, 5).map((p) => p.name) ?? [],
          topProfiles: [activeProfile.name],
          averageCpuTemp: st?.temperatureCelsius ?? null,
          averageRamUsage: st?.memoryUsedPercent ?? null,
          behaviorInsights: [
            "Berjalan di Omni Rust Core + Tauri v2 (hemat RAM >85%).",
          ],
          predictiveInsights: [],
          optimizationRecommendations: [],
        },
        memory: {
          preferences: {},
          manualRules: [],
          workflowHistory: [],
          decisions: [],
        },
        decisionSummary: {
          decisions: [],
          explanations: [],
          predictiveInsights: [],
          optimizationRecommendations: [],
          automationQualityScore: 96,
          generatedAt: now,
        },
        error: null,
        updatedAt: now,
      };
    },
    updateDashboardSafety: async (input) => input as never,
    setManualProfile: async () => ({}) as never,
    updateDashboardPreference: async () => ({}),
    forgetMemory: async () => ({}),
    exportMemory: async () => null,
    importMemory: async () => null,
    listScheduledTasks: async () => [],
    createScheduledTask: async () => ({}) as never,
    toggleScheduledTask: async () => null,
    deleteScheduledTask: async () => ({ removed: 0, remaining: [] }),
    onTaskNotice: () => noopUnsub,
    getTaskManagerSnapshot: async () => ({
      pcManager: {
        installed: false,
        serviceRunning: false,
        appOpen: false,
        packageFamilyName: null,
      },
      topProcesses: [],
      startupApps: [],
      tempJunkMb: 0,
      tempJunkFiles: 0,
      systemDriveFreeGb: null,
      systemDriveTotalGb: null,
      sampledAt: new Date().toISOString(),
    }),
    listInstalledApps: async () => [],
    openPcManager: async () =>
      "PC Manager tidak diperlukan lagi di Omni Rust Core.",
    runPcBoost: async () => {
      const res = await invoke<MemoryCleanupResult>("free_up_memory");
      return res.message;
    },
    listPendingApprovals: async () => [],
    requestApproval: async () => ({}) as never,
    approveAction: async () => null,
    rejectAction: async () => null,
    onApprovalsChanged: () => noopUnsub,
    markMaintenanceDone: async () =>
      invoke<LaptopHealthReport>("get_laptop_health_report"),
    getStartupStatus: async () => ({
      enabled: false,
      mode: "disabled",
      isAdmin: false,
      elevatedTaskRegistered: false,
      elevatedTaskPathMatches: false,
      disabledByWindowsTaskManager: false,
      supported: true,
      executablePath: null,
      registeredCommand: null,
      message: "Startup manager Tauri v2 akan ditambahkan di Fase 3.",
    }),
    setStartupEnabled: async () => ({
      enabled: false,
      mode: "disabled",
      isAdmin: false,
      elevatedTaskRegistered: false,
      elevatedTaskPathMatches: false,
      disabledByWindowsTaskManager: false,
      supported: true,
      executablePath: null,
      registeredCommand: null,
      message: "Startup manager Tauri v2 akan ditambahkan di Fase 3.",
    }),
    openStartupSettings: async () => {},
  };
}
