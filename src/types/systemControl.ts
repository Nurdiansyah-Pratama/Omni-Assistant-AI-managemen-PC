export type FanMode = "standard" | "performance";
export type BatteryMode = "full" | "balanced" | "lifespan";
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
  workloadState: WorkloadState;
  workloadSummary: string;
  heavyAppCount: number;
  batteryFullCountdownMinutes: number | null;
  samsungMagician: SamsungMagicianStatus;
  automationEnabled: boolean;
  lastAction: string;
  lastError: string;
  topMemoryProcesses: Array<{ name: string; memoryMb: number }>;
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
  status: "watching" | "waiting_delay" | "completed" | "failed" | "paused";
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
