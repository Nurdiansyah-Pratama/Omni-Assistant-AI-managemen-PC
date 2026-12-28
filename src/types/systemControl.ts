export type FanMode = "whisper" | "standard" | "performance";
export type ControlMode = "auto" | "manual";
export type BatteryMode = "full" | "balanced" | "lifespan";

export interface MyAsusState {
  fnLock: boolean;
  touchpadEnabled: boolean;
  kbdBacklightSleepMode: "never" | "ac_and_battery" | "battery_only" | string;
  kbdBacklightTimeoutMinutes: number;
  oledPixelRefresh: boolean;
  oledPixelShift: boolean;
  oledTaskbarAutohide: boolean;
  oledTaskbarTransparency: boolean;
  oledFlickerFreeDimming: number;
  visualMode: "default" | "vivid" | "manual" | "eyecare" | "ereading" | string;
  colorGamut: "native" | "srgb" | "dcip3" | "displayp3" | string;
  tru2lifeEnabled: boolean;
  targetModeEnabled: boolean;
  aiCameraMode: "off" | "lighting" | "blur" | "motion_tracking" | string;
  aiNoiseCancelingMic: string;
  aiNoiseCancelingSpeaker: boolean;
  micMuted: boolean;
  speakerMuted: boolean;
  audioInputDevice: string;
  audioOutputDevice: string;
}

export type MyAsusPatch = Partial<{
  fnLock: boolean;
  touchpadEnabled: boolean;
  kbdBacklightSleepMode: string;
  kbdBacklightTimeoutMinutes: number;
  oledPixelRefresh: boolean;
  oledTaskbarAutohide: boolean;
  oledTaskbarTransparency: boolean;
  oledFlickerFreeDimming: number;
  visualMode: string;
  colorGamut: string;
  tru2lifeEnabled: boolean;
  targetModeEnabled: boolean;
  aiCameraMode: string;
  micMuted: boolean;
  speakerMuted: boolean;
  audioInputDevice: string;
  audioOutputDevice: string;
}>;
export type WorkloadState = "idle" | "normal" | "heavy" | "gaming";
export type SamsungMode =
  | "performance"
  | "balanced"
  | "power-saving"
  | "custom"
  | "unknown";

export interface AutomationSettings {
  enabled: boolean;
  adaptiveFanByWorkload: boolean;
  hotTemperature: number;
  normalTemperature: number;
  autoBatteryProtectionEnabled: boolean;
  batteryFullHoldMinutes: number;
  batteryBalancedOnHeavyLoad: boolean;
  heavyLoadAppThreshold: number;
  memoryWarningPercent: number;
  memoryCleanupEnabled: boolean;
  checkIntervalSeconds: number;
  samsungAutomationEnabled: boolean;
  samsungPerformanceNotificationsEnabled: boolean;
  samsungHighLoadPercent: number;
  samsungIdleLoadPercent: number;
  samsungMaxPerformanceTemperature: number;
  ghelperSyncEnabled: boolean;
  autoRefreshRateEnabled: boolean;
  controlMode?: ControlMode;
  fanControlMode?: ControlMode;
  batteryControlMode?: ControlMode;
}

export interface GHelperSyncStatus {
  installed: boolean;
  running: boolean;
  syncEnabled: boolean;
  exePath: string | null;
  configPath: string;
  performanceMode: number | null;
  chargeLimit: number | null;
  lastSyncAt: string | null;
  lastSyncDirection: "omni->ghelper" | "ghelper->omni" | "wmi" | null;
}

export interface DisplayRefreshStatus {
  width: number;
  height: number;
  currentHz: number;
  supportedHz: number[];
  autoRefreshRateEnabled: boolean;
  manualOverrideHz: number | null;
}

export interface AiStudioCameraStatus {
  installed: boolean;
  running: boolean;
  exePath: string | null;
}

export interface SamsungMagicianStatus {
  installed: boolean;
  serviceRunning: boolean;
  driveName: string | null;
  temperatureCelsius: number | null;
  warningTemperatureCelsius: number | null;
  activityPercent: number | null;
  readBytesPerSecond: number | null;
  writeBytesPerSecond: number | null;
  currentMode: SamsungMode;
  recommendedMode: SamsungMode;
  recommendationReason: string;
  automaticEnabled: boolean;
  restartMayBeRequired: boolean;
  performanceAdvisory: SamsungPerformanceAdvisory | null;
}

export interface SamsungPerformanceAdvisory {
  id: string;
  message: string;
  createdAt: string;
}

export interface PcBoostResult {
  ramBeforePct: number;
  ramAfterPct: number;
  ramFreedMb: number;
  tempCleanedMb: number;
  tempFilesDeleted: number;
  trimmedProcesses: number;
  pcManagerInstalled: boolean;
  pcManagerRunning: boolean;
  triggeredBy: string;
  boostedAt: string;
  message: string;
}

export interface HardwareIntelligenceSnapshot {
  thermalTrend: {
    trend: "rising_fast" | "rising" | "stable" | "cooling" | "insufficient_data";
    deltaCPerMin: number | null;
    minRecentC: number | null;
    maxRecentC: number | null;
    sampleCount: number;
  };
  throttling: {
    suspected: boolean;
    cpuClockMhz: number | null;
    peakClockMhz: number | null;
    clockDropPercent: number | null;
    reason: string;
  };
  gpu: {
    name: string | null;
    isIntegrated: boolean;
    dedicatedVramMb: number | null;
    sharedMemoryTotalMb: number | null;
    utilizationPercent: number | null;
    temperatureCelsius: number | null;
    utilizationStatus: "available" | "unsupported" | "unavailable" | "error";
    temperatureStatus: "available" | "unsupported" | "unavailable" | "error";
    source: string;
  };
  fanVerification: {
    commandedMode: FanMode;
    verifiedMode: FanMode | null;
    verified: boolean;
    rpm: number | null;
    verifiedAt: string | null;
  };
  sensors: Array<{
    id: string;
    label: string;
    status: "available" | "unsupported" | "unavailable" | "error";
    source: string;
  }>;
  predictiveInsights: string[];
  recommendations: string[];
}

export interface SystemStatus {
  temperatureCelsius: number | null;
  temperatureSource: string;
  hardwareMonitorConnected: boolean;
  cpuLoadPercent: number | null;
  gpuName: string | null;
  gpuTemperatureCelsius: number | null;
  gpuLoadPercent: number | null;
  gpuSharedMemoryUsedMb: number | null;
  gpuSharedMemoryTotalMb: number | null;
  fanRpm: number | null;
  fanSource: string;
  memoryUsedPercent: number;
  memoryAvailableMb: number;
  onBattery: boolean;
  batteryPercent: number | null;
  fanMode: FanMode;
  batteryMode: BatteryMode;
  batteryLimit?: number;
  workloadState: WorkloadState;
  workloadSummary: string;
  heavyAppCount: number;
  batteryFullCountdownMinutes: number | null;
  pendingBatteryRule?: {
    id: string;
    threshold: number;
    title: string;
  } | null;
  isAdmin?: boolean;
  controlMode?: ControlMode;
  fanControlMode?: ControlMode;
  batteryControlMode?: ControlMode;
  ghelperLiveConnected?: boolean;
  myasus?: MyAsusState;
  activeOverrides?: {
    fan: {
      mode: FanMode;
      remainingMinutes: number;
      source?: "chat" | "panel" | "ghelper";
    } | null;
    battery: {
      mode: BatteryMode;
      remainingMinutes: number;
      source?: "chat" | "panel" | "ghelper";
    } | null;
  };
  ghelper?: GHelperSyncStatus;
  display?: DisplayRefreshStatus;
  aiStudioCamera?: AiStudioCameraStatus;
  pcManager?: PcManagerStatus;
  lastBoost?: PcBoostResult | null;
  samsungMagician: SamsungMagicianStatus;
  automationEnabled: boolean;
  lastAction: string;
  lastError: string;
  topMemoryProcesses: Array<{ name: string; memoryMb: number }>;
  hardwareIntel?: HardwareIntelligenceSnapshot;
  updatedAt: string;
}

export interface MemoryCleanupResult {
  attemptedProcesses: number;
  trimmedProcesses: number;
  releasedMb: number;
  message: string;
}

export type TaskTriggerType =
  | "battery_gte"
  | "battery_lte"
  | "ram_gte"
  | "cpu_temp_gte"
  | "power_plugged"
  | "power_unplugged"
  | "timer";

export type TaskActionType =
  | "set_battery_mode"
  | "set_fan_mode"
  | "set_samsung_mode"
  | "free_memory_safe"
  | "set_profile"
  | "notify";

export interface ScheduledTask {
  id: string;
  title: string;
  triggerType: TaskTriggerType;
  threshold?: number;
  delayMinutes: number;
  actionType: TaskActionType;
  actionArgs: Record<string, unknown>;
  repeat: boolean;
  enabled: boolean;
  status:
    | "watching"
    | "waiting_delay"
    | "waiting_approval"
    | "completed"
    | "failed"
    | "paused";
  conditionMetAt: string | null;
  executeAt: string | null;
  lastRunAt: string | null;
  lastResult: string | null;
  createdAt: string;
}

export interface CreateScheduledTaskInput {
  title?: string;
  triggerType: TaskTriggerType;
  threshold?: number;
  delayMinutes?: number;
  actionType: TaskActionType;
  actionArgs?: Record<string, unknown>;
  repeat?: boolean;
}

export interface TaskManagerProcess {
  pid: number;
  name: string;
  memoryMb: number;
  cpuSeconds: number;
  priority: string;
  windowTitle: string;
  protected: boolean;
}

export interface StartupAppEntry {
  name: string;
  command: string;
  location: "HKCU" | "HKLM" | "StartupFolder";
  canDisableSafely: boolean;
}

export interface InstalledAppEntry {
  name: string;
  publisher: string;
  version: string;
  sizeMb: number | null;
  uninstallString: string;
  source: "HKLM" | "HKCU" | "Store";
}

export interface PcManagerStatus {
  installed: boolean;
  serviceRunning: boolean;
  appOpen: boolean;
  packageFamilyName: string | null;
}

export interface TaskManagerSnapshot {
  pcManager: PcManagerStatus;
  topProcesses: TaskManagerProcess[];
  startupApps: StartupAppEntry[];
  tempJunkMb: number;
  tempJunkFiles: number;
  systemDriveFreeGb: number | null;
  systemDriveTotalGb: number | null;
  sampledAt: string;
}

export type ApprovalActionType =
  | "end_process"
  | "set_process_priority"
  | "clean_temp_files"
  | "disable_startup_app"
  | "uninstall_app";

export interface PendingApproval {
  id: string;
  actionType: ApprovalActionType;
  title: string;
  target: string;
  reason: string;
  risk: "low" | "medium" | "high";
  viaPcManager?: boolean;
  payload: Record<string, unknown>;
  status: "pending" | "approved" | "rejected" | "failed" | "expired";
  resultMessage?: string;
  createdAt: string;
  expiresAt?: string;
  resolvedAt?: string;
}

export type MaintenanceItemId =
  | "fan_cleaning"
  | "thermal_paste"
  | "battery_care"
  | "storage_cleanup"
  | "system_updates";

export interface LaptopHealthReport {
  overallScore: number;
  grade: "Prima" | "Baik" | "Perlu Perhatian" | "Butuh Perawatan";
  batteryHealth: {
    batteryName: string | null;
    manufacturer: string | null;
    chemistry: string | null;
    designCapacityMwh: number | null;
    fullChargeCapacityMwh: number | null;
    healthPercent: number | null;
    cycleCount: number | null;
    source: string;
  };
  drives: Array<{
    name: string;
    mediaType: string;
    healthStatus: string;
    operationalStatus: string;
  }>;
  volumes: Array<{
    drive: string;
    freeGb: number;
    totalGb: number;
    freePercent: number;
  }>;
  thermal: {
    idleTempAvgC: number | null;
    peakTempC: number | null;
    hotSpikesCount: number;
    sampleCount: number;
    lastTempC: number | null;
    dustOrPasteSuspected: boolean;
    thermalDiagnosis: string;
  };
  maintenance: Array<{
    id: MaintenanceItemId;
    title: string;
    description: string;
    intervalDays: number;
    lastDoneAt: string | null;
    daysSinceLast: number | null;
    daysRemaining: number | null;
    status: "ok" | "due_soon" | "due" | "urgent";
    reason: string;
  }>;
  activeTips: Array<{
    id: string;
    category: "thermal" | "fan" | "paste" | "battery" | "storage" | "general";
    severity: "info" | "warn" | "action";
    title: string;
    summary: string;
    details: string;
  }>;
  guides: Array<{
    id: "fan" | "paste" | "pads" | "battery_ssd";
    title: string;
    subtitle: string;
    bullets: string[];
  }>;
  updatedAt: string;
}

export interface StartupAppStatus {
  enabled: boolean;
  mode: "elevated_task" | "registry" | "disabled";
  isAdmin: boolean;
  elevatedTaskRegistered: boolean;
  elevatedTaskPathMatches: boolean;
  disabledByWindowsTaskManager: boolean;
  supported: boolean;
  executablePath: string | null;
  registeredCommand: string | null;
  message: string;
}
