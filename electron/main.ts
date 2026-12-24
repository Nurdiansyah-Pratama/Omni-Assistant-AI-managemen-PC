import {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  Tray,
} from "electron";
import fs from "node:fs";
import path from "node:path";
import { analyzeScreenshot, type VisionMode } from "./vision";
import { requestAiChat } from "./ai/ai_router";
import type { AiProvider } from "./ai/base_provider";
import { transcribeVoiceAudio } from "./ai/voice_transcribe";
import {
  getPublicVisionSettings,
  getVisionSettings,
  removeProviderApiKey,
  saveVisionSettings,
  testVisionProvider,
} from "./visionSettings";
import {
  getAutomationSettings,
  getSystemStatus,
  freeUpMemory,
  initializeSystemControl,
  onSystemNotice,
  openAiStudioCamera,
  openGHelper,
  openMyAsus,
  openSamsungMagicianApp,
  restoreAutoControl,
  saveAutomationSettings,
  setBatteryMode,
  setDisplayRefreshRateControl,
  setFanMode,
  setSamsungMode,
  shutdownSystemControl,
  syncNowWithGHelper,
  type AutomationSettings,
  type BatteryMode,
  type FanMode,
} from "./systemControl";
import type { SamsungMode } from "./samsungMagician";
import {
  exportDashboardMemory,
  forgetDashboardMemory,
  getDashboardSnapshot,
  importDashboardMemory,
  initializeDashboardAutomation,
  setDashboardManualProfile,
  updateDashboardPreference,
  updateDashboardSafety,
} from "./dashboard_ui";
import {
  addUserNote,
  flushMemorySync,
  getUserNotes,
  removeUserNote,
} from "./memory_manager";
import { showNotification } from "./notification_service";
import {
  initializeLocalApiServer,
  stopLocalApiServer,
} from "./local_api_server";
import {
  createAndPrepareScheduledTask,
  deleteScheduledTask,
  initializeTaskScheduler,
  listScheduledTasks,
  onSchedulerNotice,
  stopTaskScheduler,
  toggleScheduledTask,
  type CreateScheduledTaskInput,
} from "./task_scheduler";
import {
  approvePendingAction,
  getTaskManagerSnapshot,
  listInstalledApps,
  listPendingApprovals,
  onApprovalsChanged,
  openMicrosoftPcManager,
  openWindowsTaskManager,
  rejectPendingAction,
  requestUserApproval,
  runSafePcBoost,
  type ApprovalActionType,
} from "./pc_manager_bridge";
import { loadLocalEnvOnce } from "./env_loader";
import {
  flushLaptopCareSync,
  getLaptopHealthReport,
  markMaintenanceDone,
  type MaintenanceItemId,
} from "./laptop_care";
import { detectOllamaStatus, startOllamaService } from "./ai/ollama_provider";
import {
  ensureElevatedStartupOnAdminBoot,
  getStartupAppStatus,
  openWindowsStartupSettings,
  setStartupAppEnabled,
} from "./startup_manager";

const COMPACT_SIZE = { width: 280, height: 220 };
const EXPANDED_SIZE = { width: 430, height: 640 };
const SCREEN_MARGIN = 16;

// Optimasi performa & efisiensi RAM Electron/Chromium (hemat memori saat idle & aktif)
// Nonaktifkan proses akselerasi GPU D3D/ANGLE yang memakan ~125-160 MB RAM hanya untuk widget 280x220
app.disableHardwareAcceleration();
app.commandLine.appendSwitch(
  "js-flags",
  "--max-old-space-size=64 --optimize-for-size",
);
app.commandLine.appendSwitch("renderer-process-limit", "1");
app.commandLine.appendSwitch("disk-cache-size", "1048576");
app.commandLine.appendSwitch("media-cache-size", "1048576");
app.commandLine.appendSwitch("v8-cache-options", "none");
app.commandLine.appendSwitch("disable-http-cache");
app.commandLine.appendSwitch(
  "disable-features",
  "MediaRouter,OptimizationHints,Translate,AutofillServerCommunication,CalculateNativeWinOcclusion,SpareRendererForSitePerProcess,BackForwardCache",
);

// Prevent duplicate instances and port 17878 collisions
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

let assistantWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let compactPosition: { x: number; y: number } | null = null;
let isExpanded = false;
let isAlwaysOnTop = true;
let isStartupEnabled = false;
let isElevatedStartupMode = false;
let isRunningAsAdmin = false;
let activeStreamAbort: AbortController | null = null;

function getDefaultWindowPosition(width: number, height: number) {
  const { workArea } = screen.getPrimaryDisplay();

  return {
    x: workArea.x + workArea.width - width - SCREEN_MARGIN,
    y: workArea.y + workArea.height - height - SCREEN_MARGIN,
  };
}

function getPositionFile() {
  return path.join(app.getPath("userData"), "window-position.json");
}

function loadWindowPosition() {
  try {
    const position = JSON.parse(
      fs.readFileSync(getPositionFile(), "utf8"),
    ) as { x?: unknown; y?: unknown };

    if (typeof position.x === "number" && typeof position.y === "number") {
      compactPosition = { x: position.x, y: position.y };
    }
  } catch {
    compactPosition = null;
  }
}

function saveWindowPosition() {
  if (!compactPosition) return;

  try {
    fs.writeFileSync(getPositionFile(), JSON.stringify(compactPosition));
  } catch {
    // Position persistence should never prevent the assistant from running.
  }
}

function clampToDisplay(
  position: { x: number; y: number },
  size: { width: number; height: number },
) {
  const display = screen.getDisplayNearestPoint(position);
  const { workArea } = display;

  return {
    x: Math.min(
      Math.max(position.x, workArea.x),
      workArea.x + workArea.width - size.width,
    ),
    y: Math.min(
      Math.max(position.y, workArea.y),
      workArea.y + workArea.height - size.height,
    ),
  };
}

function resizeAssistantWindow(expanded: boolean) {
  if (!assistantWindow) return;

  isExpanded = expanded;
  const size = expanded ? EXPANDED_SIZE : COMPACT_SIZE;
  const compactBounds =
    compactPosition ??
    getDefaultWindowPosition(COMPACT_SIZE.width, COMPACT_SIZE.height);
  const position = expanded
    ? clampToDisplay(
        {
          x: compactBounds.x + COMPACT_SIZE.width - EXPANDED_SIZE.width,
          y: compactBounds.y + COMPACT_SIZE.height - EXPANDED_SIZE.height,
        },
        size,
      )
    : clampToDisplay(compactBounds, size);

  assistantWindow.setBounds({ ...size, ...position }, true);
  if (!expanded) {
    // Release transient Chromium caches when returning to compact idle widget
    void assistantWindow.webContents.session.clearCache().catch(() => {});
    void assistantWindow.webContents.session.clearCodeCaches({}).catch(() => {});
  }
}

function sendQuickActionToRenderer(action: {
  type: "toggle-chat" | "open-chat" | "analyze-screen" | "clipboard-ask";
  payload?: string;
}) {
  if (!assistantWindow || assistantWindow.isDestroyed()) {
    createAssistantWindow();
  }
  if (!assistantWindow) return;

  if (!assistantWindow.isVisible()) {
    assistantWindow.show();
  }
  assistantWindow.focus();
  assistantWindow.webContents.send("assistant:quick-action", action);
}

function resolveTrayIcon() {
  const candidates = [
    path.join(process.resourcesPath ?? "", "tray-icon.png"),
    path.join(process.resourcesPath ?? "", "icon.png"),
    path.join(app.getAppPath(), "build", "tray-icon.png"),
    path.join(app.getAppPath(), "build", "icon.png"),
    path.join(process.cwd(), "build", "tray-icon.png"),
    path.join(process.cwd(), "build", "icon.png"),
  ];

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      const img = nativeImage.createFromPath(candidate);
      if (!img.isEmpty()) {
        return img.resize({ width: 16, height: 16 });
      }
    }
  }

  // Fallback minimal embedded 16x16 cyan dot PNG data URL
  return nativeImage.createEmpty();
}

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    {
      label: "Buka / Tutup Chat (Ctrl+Shift+Space)",
      click: () => sendQuickActionToRenderer({ type: "toggle-chat" }),
    },
    {
      label: "Analisis Layar (Ctrl+Shift+S)",
      click: () => sendQuickActionToRenderer({ type: "analyze-screen" }),
    },
    {
      label: "Tanya Clipboard (Ctrl+Shift+V)",
      click: () =>
        sendQuickActionToRenderer({
          type: "clipboard-ask",
          payload: clipboard.readText().trim().slice(0, 6000),
        }),
    },
    { type: "separator" },
    {
      label: "Ringankan RAM Sekarang",
      click: () => {
        void freeUpMemory()
          .then((res) => showNotification("Omni Assistant", res.message))
          .catch(() => {});
      },
    },
    {
      label: assistantWindow?.isVisible() ? "Sembunyikan Omni" : "Tampilkan Omni",
      click: () => {
        if (!assistantWindow) return;
        if (assistantWindow.isVisible()) {
          assistantWindow.hide();
        } else {
          assistantWindow.show();
          assistantWindow.focus();
        }
        tray?.setContextMenu(buildTrayMenu());
      },
    },
    {
      label: "Selalu di Atas (Always on Top)",
      type: "checkbox",
      checked: isAlwaysOnTop,
      click: (item) => {
        isAlwaysOnTop = item.checked;
        assistantWindow?.setAlwaysOnTop(isAlwaysOnTop, "floating");
      },
    },
    {
      label: isElevatedStartupMode
        ? "Auto-Start Admin saat Boot (Task Scheduler)"
        : "Jalankan saat Windows Startup (Startup Apps)",
      type: "checkbox",
      checked: isStartupEnabled,
      click: (item) => {
        void setStartupAppEnabled(item.checked)
          .then((status) => {
            isStartupEnabled = status.enabled;
            isElevatedStartupMode = status.mode === "elevated_task";
            isRunningAsAdmin = status.isAdmin;
            tray?.setContextMenu(buildTrayMenu());
            showNotification("Omni Assistant", status.message);
          })
          .catch((error) => {
            showNotification(
              "Omni Assistant",
              error instanceof Error
                ? error.message
                : "Gagal mengubah pengaturan Startup Windows.",
            );
          });
      },
    },
    { type: "separator" },
    {
      label: "Keluar Omni Assistant",
      click: () => app.quit(),
    },
  ]);
}

function syncTrayStartupState() {
  void ensureElevatedStartupOnAdminBoot()
    .then(({ status, justRegistered }) => {
      isStartupEnabled = status.enabled;
      isElevatedStartupMode = status.mode === "elevated_task";
      isRunningAsAdmin = status.isAdmin;
      tray?.setToolTip(
        isRunningAsAdmin
          ? "Omni Assistant (Admin) — Ctrl+Shift+Space untuk Chat"
          : "Omni Assistant — Ctrl+Shift+Space untuk Chat",
      );
      tray?.setContextMenu(buildTrayMenu());
      if (justRegistered) {
        showNotification(
          "Omni Assistant",
          "✅ Auto-Admin saat Boot aktif! Mulai restart berikutnya, Omni otomatis berjalan sebagai Administrator tanpa perlu Run as Admin lagi.",
        );
      }
    })
    .catch(() => {});
}

function createSystemTray() {
  if (tray) return;
  try {
    tray = new Tray(resolveTrayIcon());
    tray.setToolTip("Omni Assistant — Ctrl+Shift+Space untuk Chat");
    tray.setContextMenu(buildTrayMenu());
    tray.on("click", () => {
      if (!assistantWindow) {
        createAssistantWindow();
        return;
      }
      if (!assistantWindow.isVisible()) {
        assistantWindow.show();
      }
      assistantWindow.focus();
      tray?.setContextMenu(buildTrayMenu());
    });
  } catch (error) {
    console.warn("[omni-tray] gagal inisialisasi tray:", error);
  }
}

function registerGlobalShortcuts() {
  try {
    globalShortcut.register("CommandOrControl+Shift+Space", () => {
      sendQuickActionToRenderer({ type: "toggle-chat" });
    });
    globalShortcut.register("CommandOrControl+Shift+S", () => {
      sendQuickActionToRenderer({ type: "analyze-screen" });
    });
    globalShortcut.register("CommandOrControl+Shift+V", () => {
      const text = clipboard.readText().trim().slice(0, 6000);
      sendQuickActionToRenderer({ type: "clipboard-ask", payload: text });
    });
  } catch (error) {
    console.warn("[omni-shortcuts] gagal mendaftarkan global shortcut:", error);
  }
}

function createAssistantWindow() {
  loadWindowPosition();
  const position = clampToDisplay(
    compactPosition ??
      getDefaultWindowPosition(COMPACT_SIZE.width, COMPACT_SIZE.height),
    COMPACT_SIZE,
  );
  compactPosition = position;

  const iconPath = [
    path.join(process.resourcesPath ?? "", "icon.png"),
    path.join(app.getAppPath(), "build", "icon.png"),
    path.join(process.cwd(), "build", "icon.png"),
  ].find((candidate) => candidate && fs.existsSync(candidate));

  assistantWindow = new BrowserWindow({
    ...COMPACT_SIZE,
    ...position,
    icon: iconPath,
    frame: false,
    transparent: true,
    resizable: false,
    alwaysOnTop: isAlwaysOnTop,
    skipTaskbar: true,
    hasShadow: false,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      backgroundThrottling: true,
    },
  });

  assistantWindow.setAlwaysOnTop(isAlwaysOnTop, "floating");
  assistantWindow.on("moved", () => {
    if (!assistantWindow || isExpanded) return;
    const [x, y] = assistantWindow.getPosition();
    compactPosition = { x, y };
    saveWindowPosition();
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    void assistantWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    assistantWindow.webContents.session.webRequest.onHeadersReceived(
      (details, callback) => {
        callback({
          responseHeaders: {
            ...details.responseHeaders,
            "Content-Security-Policy": [
              "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' http://127.0.0.1:* http://localhost:*; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
            ],
          },
        });
      },
    );
    void assistantWindow.loadFile(path.join(__dirname, "../dist/index.html"));
  }

  assistantWindow.on("closed", () => {
    assistantWindow = null;
  });
}

if (gotSingleInstanceLock) {
  app.on("second-instance", () => {
    sendQuickActionToRenderer({ type: "open-chat" });
  });

  app.whenReady().then(() => {
    loadLocalEnvOnce();
    initializeSystemControl();
    initializeDashboardAutomation();
    initializeLocalApiServer();
    initializeTaskScheduler();

    onSchedulerNotice((notice) => {
      if (assistantWindow && !assistantWindow.isDestroyed()) {
        assistantWindow.webContents.send("assistant:task-notice", notice);
      }
    });

    onSystemNotice((notice) => {
      if (assistantWindow && !assistantWindow.isDestroyed()) {
        assistantWindow.webContents.send("assistant:task-notice", {
          ...notice,
          taskId: "system-auto",
        });
      }
    });

    onApprovalsChanged((items) => {
      if (assistantWindow && !assistantWindow.isDestroyed()) {
        assistantWindow.webContents.send("assistant:approvals-changed", items);
      }
    });

    ipcMain.on("assistant:set-expanded", (_event, expanded: boolean) => {
      resizeAssistantWindow(expanded);
    });

    ipcMain.on("assistant:close", () => {
      assistantWindow?.close();
    });

    ipcMain.handle(
      "assistant:analyze-screen",
      async (
        _event,
        input?: { mode?: VisionMode; userPrompt?: string },
      ) => {
        const cursorPoint = screen.getCursorScreenPoint();
        const display = screen.getDisplayNearestPoint(cursorPoint);
        const sources = await desktopCapturer.getSources({
          types: ["screen"],
          thumbnailSize: display.size,
          fetchWindowIcons: false,
        });
        const source =
          sources.find((item) => item.display_id === String(display.id)) ??
          sources[0];

        if (!source) {
          throw new Error("Tidak dapat mengambil snapshot layar.");
        }

        const mode: VisionMode =
          input?.mode === "coding" || input?.mode === "design"
            ? input.mode
            : "general";
        const visionSettings = getVisionSettings();
        const result = await analyzeScreenshot({
          image: source.thumbnail,
          mode,
          userPrompt: input?.userPrompt,
          settings: visionSettings,
        });

        return {
          capturedAt: new Date().toISOString(),
          displayName: source.name,
          width: display.size.width,
          height: display.size.height,
          provider: result.provider,
          analysis: result.analysis,
        };
      },
    );

    ipcMain.handle("system:get-status", () => getSystemStatus());
    ipcMain.handle("system:get-settings", () => getAutomationSettings());
    ipcMain.handle("system:free-memory", () => freeUpMemory());
    ipcMain.handle(
      "system:save-settings",
      (_event, input: AutomationSettings) => saveAutomationSettings(input),
    );
    ipcMain.handle("system:set-fan-mode", (_event, mode: FanMode) =>
      setFanMode(mode, { isManual: true }),
    );
    ipcMain.handle(
      "system:set-battery-mode",
      (_event, mode: BatteryMode) => setBatteryMode(mode, true),
    );
    ipcMain.handle(
      "system:restore-auto",
      (_event, target?: "all" | "fan" | "battery") => {
        const res = restoreAutoControl(target ?? "all");
        if (!target || target === "all") {
          void setDashboardManualProfile(null).catch(() => {});
        }
        return res;
      },
    );
    ipcMain.handle("system:open-myasus", () => openMyAsus());
    ipcMain.handle("system:open-ghelper", () => openGHelper());
    ipcMain.handle("system:sync-ghelper", () => syncNowWithGHelper());
    ipcMain.handle("system:set-refresh-rate", (_event, hz: number) =>
      setDisplayRefreshRateControl(Number(hz), { isManual: true }),
    );
    ipcMain.handle("system:open-ai-studio-camera", () => openAiStudioCamera());
    ipcMain.handle("system:open-samsung-magician", () =>
      openSamsungMagicianApp(),
    );
    ipcMain.handle(
      "system:set-samsung-mode",
      (_event, mode: SamsungMode) => setSamsungMode(mode),
    );

    ipcMain.handle("assistant:get-vision-settings", () =>
      getPublicVisionSettings(),
    );

    ipcMain.handle("assistant:save-vision-settings", (_event, input) =>
      saveVisionSettings(input),
    );

    ipcMain.handle(
      "assistant:remove-provider-api-key",
      (_event, provider: AiProvider) => removeProviderApiKey(provider),
    );

    ipcMain.handle("assistant:test-provider", (_event, provider: AiProvider) =>
      testVisionProvider(provider),
    );

    ipcMain.handle("assistant:chat", (_event, input: unknown) =>
      requestAiChat(
        input && typeof input === "object" && "messages" in input
          ? (input as {
              messages: unknown;
              mode?: VisionMode;
              focus?: string;
            })
          : { messages: input },
      ),
    );

    ipcMain.handle("assistant:chat-stream", async (event, input: unknown) => {
      activeStreamAbort?.abort();
      const abortController = new AbortController();
      activeStreamAbort = abortController;

      const req =
        input && typeof input === "object" && "messages" in input
          ? (input as {
              requestId?: string;
              messages: unknown;
              mode?: VisionMode;
              focus?: string;
            })
          : { messages: input };

      const requestId = req.requestId ?? `${Date.now()}`;

      try {
        const response = await requestAiChat(
          {
            messages: req.messages,
            mode: req.mode,
            focus: req.focus,
          },
          {
            signal: abortController.signal,
            onEvent: (streamEvent) => {
              if (!event.sender.isDestroyed()) {
                event.sender.send("assistant:chat-stream-event", {
                  requestId,
                  ...streamEvent,
                });
              }
            },
          },
        );
        return response;
      } finally {
        if (activeStreamAbort === abortController) {
          activeStreamAbort = null;
        }
      }
    });

    ipcMain.on("assistant:chat-abort", () => {
      activeStreamAbort?.abort();
      activeStreamAbort = null;
    });

    ipcMain.handle(
      "assistant:transcribe-audio",
      (_event, input: { audioBase64: string; mimeType?: string }) =>
        transcribeVoiceAudio(input),
    );

    ipcMain.handle("assistant:read-clipboard", () =>
      clipboard.readText().trim().slice(0, 8000),
    );

    ipcMain.handle("memory:get-notes", () => getUserNotes());
    ipcMain.handle("memory:add-note", (_event, note: string) =>
      addUserNote(note),
    );
    ipcMain.handle("memory:remove-note", (_event, id: string) =>
      removeUserNote(id),
    );

    ipcMain.handle("dashboard:get-snapshot", () => getDashboardSnapshot());
    ipcMain.handle("dashboard:update-safety", (_event, input) =>
      updateDashboardSafety(input),
    );
    ipcMain.handle("dashboard:set-manual-profile", (_event, profileName) =>
      setDashboardManualProfile(profileName),
    );
    ipcMain.handle("dashboard:update-preference", (_event, input) =>
      updateDashboardPreference(input),
    );
    ipcMain.handle("dashboard:forget-memory", () => forgetDashboardMemory());
    ipcMain.handle("dashboard:export-memory", () => exportDashboardMemory());
    ipcMain.handle("dashboard:import-memory", () => importDashboardMemory());

    ipcMain.handle("tasks:list", () => listScheduledTasks());
    ipcMain.handle(
      "tasks:create",
      async (_event, input: CreateScheduledTaskInput) =>
        (await createAndPrepareScheduledTask(input)).task,
    );
    ipcMain.handle(
      "tasks:toggle",
      (_event, input: { id: string; enabled: boolean }) =>
        toggleScheduledTask(input.id, input.enabled),
    );
    ipcMain.handle("tasks:delete", (_event, idOrAll: string) =>
      deleteScheduledTask(idOrAll),
    );

    ipcMain.handle("pcmanager:snapshot", (_event, force?: boolean) =>
      getTaskManagerSnapshot(Boolean(force)),
    );
    ipcMain.handle("pcmanager:installed-apps", (_event, query?: string) =>
      listInstalledApps(query),
    );
    ipcMain.handle("pcmanager:open", () => openMicrosoftPcManager());
    ipcMain.handle("pcmanager:open-taskmgr", () => openWindowsTaskManager());
    ipcMain.handle("pcmanager:boost", (_event, openUi?: boolean) =>
      runSafePcBoost(Boolean(openUi)),
    );

    ipcMain.handle("approvals:list", () => listPendingApprovals());
    ipcMain.handle(
      "approvals:request",
      (
        _event,
        input: {
          actionType: ApprovalActionType;
          title: string;
          target: string;
          reason: string;
          risk: "low" | "medium" | "high";
          viaPcManager?: boolean;
          payload: Record<string, unknown>;
        },
      ) => requestUserApproval(input),
    );
    ipcMain.handle("approvals:approve", (_event, id: string) =>
      approvePendingAction(id),
    );
    ipcMain.handle("approvals:reject", (_event, id: string) =>
      rejectPendingAction(id),
    );

    ipcMain.handle("care:get-report", (_event, force?: boolean) =>
      getLaptopHealthReport(Boolean(force)),
    );
    ipcMain.handle(
      "care:mark-done",
      (_event, input: { itemId: MaintenanceItemId; note?: string }) =>
        markMaintenanceDone(input.itemId, input.note),
    );
    ipcMain.handle("ollama:detect", (_event, baseUrl?: string) =>
      detectOllamaStatus(baseUrl),
    );
    ipcMain.handle("ollama:start", (_event, baseUrl?: string) =>
      startOllamaService(baseUrl),
    );

    ipcMain.handle("system:get-startup-status", () => getStartupAppStatus());
    ipcMain.handle(
      "system:set-startup-enabled",
      async (_event, enabled: boolean) => {
        const status = await setStartupAppEnabled(Boolean(enabled));
        isStartupEnabled = status.enabled;
        isElevatedStartupMode = status.mode === "elevated_task";
        isRunningAsAdmin = status.isAdmin;
        tray?.setContextMenu(buildTrayMenu());
        return status;
      },
    );
    ipcMain.handle("system:open-startup-settings", () =>
      openWindowsStartupSettings(),
    );

    createAssistantWindow();
    createSystemTray();
    syncTrayStartupState();
    registerGlobalShortcuts();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createAssistantWindow();
      }
    });
  });

  app.on("before-quit", () => {
    activeStreamAbort?.abort();
    globalShortcut.unregisterAll();
    shutdownSystemControl();
    stopTaskScheduler();
    flushMemorySync();
    flushLaptopCareSync();
    stopLocalApiServer();
    tray?.destroy();
    tray = null;
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      stopTaskScheduler();
      flushMemorySync();
      flushLaptopCareSync();
      stopLocalApiServer();
      app.quit();
    }
  });
}
