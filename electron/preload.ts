import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("assistant", {
  setExpanded: (expanded: boolean) => {
    ipcRenderer.send("assistant:set-expanded", expanded);
  },
  close: () => {
    ipcRenderer.send("assistant:close");
  },
  analyzeScreen: (input?: { mode?: string; userPrompt?: string }) =>
    ipcRenderer.invoke("assistant:analyze-screen", input),
  getVisionSettings: () =>
    ipcRenderer.invoke("assistant:get-vision-settings"),
  saveVisionSettings: (input: unknown) =>
    ipcRenderer.invoke("assistant:save-vision-settings", input),
  removeProviderApiKey: (provider: string) =>
    ipcRenderer.invoke("assistant:remove-provider-api-key", provider),
  testProvider: (provider: string) =>
    ipcRenderer.invoke("assistant:test-provider", provider),
  chat: (messages: unknown) =>
    ipcRenderer.invoke("assistant:chat", messages),
  chatStream: (input: unknown) =>
    ipcRenderer.invoke("assistant:chat-stream", input),
  abortChat: () => {
    ipcRenderer.send("assistant:chat-abort");
  },
  onChatStreamEvent: (
    callback: (event: {
      requestId: string;
      type: "delta" | "tool" | "status";
      delta?: string;
      status?: string;
      action?: { tool: string; summary: string; ok: boolean };
    }) => void,
  ) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: {
        requestId: string;
        type: "delta" | "tool" | "status";
        delta?: string;
        status?: string;
        action?: { tool: string; summary: string; ok: boolean };
      },
    ) => callback(payload);
    ipcRenderer.on("assistant:chat-stream-event", listener);
    return () => {
      ipcRenderer.removeListener("assistant:chat-stream-event", listener);
    };
  },
  onQuickAction: (
    callback: (action: {
      type: "toggle-chat" | "open-chat" | "analyze-screen" | "clipboard-ask";
      payload?: string;
    }) => void,
  ) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      action: {
        type: "toggle-chat" | "open-chat" | "analyze-screen" | "clipboard-ask";
        payload?: string;
      },
    ) => callback(action);
    ipcRenderer.on("assistant:quick-action", listener);
    return () => {
      ipcRenderer.removeListener("assistant:quick-action", listener);
    };
  },
  transcribeAudio: (input: { audioBase64: string; mimeType?: string }) =>
    ipcRenderer.invoke("assistant:transcribe-audio", input),
  readClipboard: () => ipcRenderer.invoke("assistant:read-clipboard"),
  getMemoryNotes: () => ipcRenderer.invoke("memory:get-notes"),
  addMemoryNote: (note: string) => ipcRenderer.invoke("memory:add-note", note),
  removeMemoryNote: (id: string) =>
    ipcRenderer.invoke("memory:remove-note", id),
  getSystemStatus: () => ipcRenderer.invoke("system:get-status"),
  getAutomationSettings: () => ipcRenderer.invoke("system:get-settings"),
  freeUpMemory: () => ipcRenderer.invoke("system:free-memory"),
  saveAutomationSettings: (input: unknown) =>
    ipcRenderer.invoke("system:save-settings", input),
  setFanMode: (mode: string) =>
    ipcRenderer.invoke("system:set-fan-mode", mode),
  setBatteryMode: (mode: string) =>
    ipcRenderer.invoke("system:set-battery-mode", mode),
  restoreAutoControl: (target?: "all" | "fan" | "battery") =>
    ipcRenderer.invoke("system:restore-auto", target),
  openMyAsus: () => ipcRenderer.invoke("system:open-myasus"),
  openGHelper: () => ipcRenderer.invoke("system:open-ghelper"),
  syncGHelper: () => ipcRenderer.invoke("system:sync-ghelper"),
  setDisplayRefreshRate: (hz: number) =>
    ipcRenderer.invoke("system:set-refresh-rate", hz),
  openAiStudioCamera: () => ipcRenderer.invoke("system:open-ai-studio-camera"),
  openSamsungMagician: () =>
    ipcRenderer.invoke("system:open-samsung-magician"),
  setSamsungMode: (mode: string) =>
    ipcRenderer.invoke("system:set-samsung-mode", mode),
  getDashboardSnapshot: () =>
    ipcRenderer.invoke("dashboard:get-snapshot"),
  updateDashboardSafety: (input: unknown) =>
    ipcRenderer.invoke("dashboard:update-safety", input),
  setManualProfile: (profileName: string | null) =>
    ipcRenderer.invoke("dashboard:set-manual-profile", profileName),
  updateDashboardPreference: (input: unknown) =>
    ipcRenderer.invoke("dashboard:update-preference", input),
  forgetMemory: () => ipcRenderer.invoke("dashboard:forget-memory"),
  exportMemory: () => ipcRenderer.invoke("dashboard:export-memory"),
  importMemory: () => ipcRenderer.invoke("dashboard:import-memory"),
  listScheduledTasks: () => ipcRenderer.invoke("tasks:list"),
  createScheduledTask: (input: unknown) =>
    ipcRenderer.invoke("tasks:create", input),
  toggleScheduledTask: (input: { id: string; enabled: boolean }) =>
    ipcRenderer.invoke("tasks:toggle", input),
  deleteScheduledTask: (idOrAll: string) =>
    ipcRenderer.invoke("tasks:delete", idOrAll),
  onTaskNotice: (
    callback: (notice: {
      id: string;
      taskId: string;
      message: string;
      createdAt: string;
    }) => void,
  ) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      notice: {
        id: string;
        taskId: string;
        message: string;
        createdAt: string;
      },
    ) => callback(notice);
    ipcRenderer.on("assistant:task-notice", listener);
    return () => {
      ipcRenderer.removeListener("assistant:task-notice", listener);
    };
  },
  getTaskManagerSnapshot: (force?: boolean) =>
    ipcRenderer.invoke("pcmanager:snapshot", force),
  listInstalledApps: (query?: string) =>
    ipcRenderer.invoke("pcmanager:installed-apps", query),
  openPcManager: () => ipcRenderer.invoke("pcmanager:open"),
  openTaskManager: () => ipcRenderer.invoke("pcmanager:open-taskmgr"),
  runPcBoost: (openUi?: boolean) =>
    ipcRenderer.invoke("pcmanager:boost", openUi),
  listPendingApprovals: () => ipcRenderer.invoke("approvals:list"),
  requestApproval: (input: unknown) =>
    ipcRenderer.invoke("approvals:request", input),
  approveAction: (id: string) => ipcRenderer.invoke("approvals:approve", id),
  rejectAction: (id: string) => ipcRenderer.invoke("approvals:reject", id),
  onApprovalsChanged: (callback: (items: unknown[]) => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      items: unknown[],
    ) => callback(items);
    ipcRenderer.on("assistant:approvals-changed", listener);
    return () => {
      ipcRenderer.removeListener("assistant:approvals-changed", listener);
    };
  },
  getLaptopHealthReport: (force?: boolean) =>
    ipcRenderer.invoke("care:get-report", force),
  markMaintenanceDone: (input: { itemId: string; note?: string }) =>
    ipcRenderer.invoke("care:mark-done", input),
  detectOllama: (baseUrl?: string) =>
    ipcRenderer.invoke("ollama:detect", baseUrl),
  startOllama: (baseUrl?: string) =>
    ipcRenderer.invoke("ollama:start", baseUrl),
  getStartupStatus: () => ipcRenderer.invoke("system:get-startup-status"),
  setStartupEnabled: (enabled: boolean) =>
    ipcRenderer.invoke("system:set-startup-enabled", enabled),
  openStartupSettings: () =>
    ipcRenderer.invoke("system:open-startup-settings"),
});
