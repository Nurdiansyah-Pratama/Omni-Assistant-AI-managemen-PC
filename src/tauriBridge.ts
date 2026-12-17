/**
 * Tauri v2 Runtime Bridge (`window.assistant` adapter).
 * Activates ONLY when running inside Tauri v2 (`__TAURI_INTERNALS__` present).
 * Leaves Electron preload (`electron/preload.ts`) 100% untouched!
 */
import { invoke } from "@tauri-apps/api/core";
import type {
  AutomationSettings,
  BatteryMode,
  FanMode,
  LaptopHealthReport,
  MemoryCleanupResult,
  SystemStatus,
} from "./types/systemControl";

export function installTauriBridgeIfNeeded() {
  if (typeof window === "undefined") return;
  if (window.assistant) return;
  if (!("__TAURI_INTERNALS__" in window)) return;

  const noopUnsub = () => {};

  window.assistant = {
    setExpanded: (expanded: boolean) => {
      void invoke("set_expanded", { expanded });
    },
    close: () => {
      void invoke("close_window");
    },

    // --- Fase 1 Fully Native Rust Hardware, ASUS ATKACPI, G-Helper Sync & Display ---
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
    getMemoryNotes: () => invoke("get_memory_notes"),
    addMemoryNote: (note: string) => invoke("add_memory_note", { note }),
    removeMemoryNote: (id: string) => invoke("remove_memory_note", { id }),
    getLaptopHealthReport: () =>
      invoke<LaptopHealthReport>("get_laptop_health_report"),

    // --- Fase 1 Direct Rust Hardware Chat (Fase 2 will wire full 7-provider streaming AI) ---
    chat: (input) => invoke("chat_direct_command", { input }),
    chatStream: (input) => invoke("chat_direct_command", { input }),
    abortChat: () => {},
    onChatStreamEvent: () => noopUnsub,
    onQuickAction: () => noopUnsub,
    transcribeAudio: async () => ({
      ok: false,
      error: "Voice STT akan disambungkan pada Fase 2 Tauri Rust.",
    }),
    readClipboard: async () => "",
    analyzeScreen: async () =>
      ({
        displayName: "Primary",
        width: 2880,
        height: 1800,
        analysis:
          "Vision screenshot analyzer akan disambungkan pada Fase 2 Tauri Rust.",
        summary:
          "Vision screenshot analyzer akan disambungkan pada Fase 2 Tauri Rust.",
        tips: [],
        mode: "general",
        provider: "ollama",
        model: "fase-1",
        capturedAt: new Date().toISOString(),
      }) as never,
    getVisionSettings: async () =>
      ({
        selectedProvider: "ollama",
        autoFallback: true,
        providers: {},
      }) as never,
    saveVisionSettings: async () =>
      ({
        selectedProvider: "ollama",
        autoFallback: true,
        providers: {},
      }) as never,
    removeProviderApiKey: async () =>
      ({
        selectedProvider: "ollama",
        autoFallback: true,
        providers: {},
      }) as never,
    testProvider: async () =>
      ({
        settings: { selectedProvider: "ollama", autoFallback: true, providers: {} },
        result: { ok: false, message: "Multi-provider AI aktif di Fase 2." },
      }) as never,
    setSamsungMode: async () => {},
    openSamsungMagician: async () => {},
    getDashboardSnapshot: async () =>
      ({
        profile: { activeProfile: { name: "Auto (Rust Core)" }, manualProfile: null, profiles: [] },
        context: { activeApp: "", detectedActivity: "Omni Rust Core" },
        safety: { requireApproval: true },
        recentDecisions: [],
      }) as never,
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
    getTaskManagerSnapshot: async () =>
      ({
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
    openPcManager: async () => "PC Manager tidak diperlukan lagi di Omni Rust Core.",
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
    detectOllama: async () =>
      ({
        running: false,
        baseUrl: "http://127.0.0.1:11434",
        models: [],
      }) as never,
    startOllama: async () =>
      ({
        running: false,
        baseUrl: "http://127.0.0.1:11434",
        models: [],
      }) as never,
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
