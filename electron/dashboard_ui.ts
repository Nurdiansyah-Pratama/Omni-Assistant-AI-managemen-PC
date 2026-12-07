import { getCurrentContext, type SystemContext } from "./context_monitor";
import {
  evaluateProfile,
  getManualProfile,
  getProfileLogs,
  getProfiles,
  setManualProfile,
  type ProfileEvaluation,
} from "./profile_manager";
import {
  exportMemory,
  forgetMemory,
  getMemory,
  getMemoryInsights,
  importMemory,
  learnFromContext,
  updatePreference,
} from "./memory_manager";
import { getWorkflowLogs, getWorkflowRules, runWorkflows } from "./workflow_engine";
import {
  getActionLogs,
  getSafetySettings,
  checkAction,
  markActionResult,
  updateSafetySettings,
  type SafetySettings,
} from "./safety_guard";
import { runAutomationAction } from "./automation_actions";
import type { ProfileRule } from "./profile_manager";
import {
  evaluateDecisions,
  type DecisionSummary,
} from "./decision_engine";
import {
  hasActiveBatteryOverride,
  hasActiveFanOverride,
} from "./systemControl";

export interface DashboardSnapshot {
  context: SystemContext | null;
  profile: ProfileEvaluation | null;
  manualProfile: string | null;
  profiles: ReturnType<typeof getProfiles>;
  workflows: ReturnType<typeof getWorkflowRules>;
  workflowLogs: ReturnType<typeof getWorkflowLogs>;
  actionLogs: ReturnType<typeof getActionLogs>;
  safety: SafetySettings;
  memoryInsights: ReturnType<typeof getMemoryInsights>;
  memory: ReturnType<typeof getMemory>;
  decisionSummary: DecisionSummary | null;
  error: string | null;
  updatedAt: string;
}

let timer: NodeJS.Timeout | null = null;
let latestContext: SystemContext | null = null;
let latestProfile: ProfileEvaluation | null = null;
let latestDecisionSummary: DecisionSummary | null = null;
let lastAppliedProfileName: string | null = null;
let lastDashboardError: string | null = null;
let lastSampledAt = 0;

async function applyProfilePolicy(profile: ProfileRule) {
  if (lastAppliedProfileName === profile.name) return;

  const actions: Array<{
    name: Parameters<typeof runAutomationAction>[0];
    risk: "low" | "medium";
  }> = [];

  // Respect temporary user overrides & pending chat battery rules (e.g. wait for 98%/100% before Balanced)
  if (!hasActiveFanOverride()) {
    if (profile.fanMode === "performance") {
      actions.push({ name: "setFanPerformance", risk: "low" });
    } else if (profile.fanMode === "standard") {
      actions.push({ name: "setFanStandard", risk: "low" });
    }
  }

  if (!hasActiveBatteryOverride()) {
    if (profile.batteryMode === "balanced") {
      actions.push({ name: "setBatteryBalanced", risk: "low" });
    } else if (profile.batteryMode === "lifespan") {
      actions.push({ name: "setBatteryLifespan", risk: "low" });
    }
  }

  if (profile.ssdMode === "balanced" || profile.ssdMode === "standard") {
    actions.push({ name: "setSSDBalanced", risk: "low" });
  } else if (profile.ssdMode === "power-saving") {
    actions.push({ name: "setSSDPowerSaving", risk: "low" });
  } else if (profile.ssdMode === "performance") {
    actions.push({ name: "setSSDPerformance", risk: "medium" });
  }

  if (profile.memoryManagement === "safe-trim") {
    actions.push({ name: "freeMemorySafe", risk: "medium" });
  }

  for (const action of actions) {
    const safety = checkAction({
      action: `profile:${profile.name}:${action.name}`,
      risk: action.risk,
      cooldownSeconds: profile.cooldownSeconds,
    });
    if (safety.status !== "allowed") continue;

    try {
      const result = await runAutomationAction(action.name);
      markActionResult(
        `profile:${profile.name}:${action.name}`,
        "success",
        result,
      );
    } catch (error) {
      markActionResult(
        `profile:${profile.name}:${action.name}`,
        "failed",
        error instanceof Error ? error.message : "Profile action gagal.",
      );
    }
  }

  lastAppliedProfileName = profile.name;
}

async function sampleDashboard() {
  try {
    latestContext = await getCurrentContext();
    latestProfile = evaluateProfile(latestContext);
    latestDecisionSummary = evaluateDecisions(latestContext, latestProfile);
    learnFromContext(latestContext, latestProfile.activeProfile.name);
    await applyProfilePolicy(latestProfile.activeProfile);
    await runWorkflows(latestContext);
    lastDashboardError = null;
    lastSampledAt = Date.now();
  } catch (error) {
    lastDashboardError =
      error instanceof Error
        ? error.message
        : "Dashboard automation gagal membaca context.";
  }
}

export function initializeDashboardAutomation() {
  if (timer) clearInterval(timer);
  // Avoid spawning background PowerShell telemetry while paused or in dry-run idle mode.
  // Data is sampled on-demand when the user opens Dash/PC or chats with context enabled.
  timer = setInterval(() => {
    const safety = getSafetySettings();
    if (safety.paused || safety.dryRun) return;
    void sampleDashboard();
  }, 30_000);
}

export async function getDashboardSnapshot(): Promise<DashboardSnapshot> {
  if (!latestContext || !latestProfile || Date.now() - lastSampledAt > 12_000) {
    await sampleDashboard();
  }

  const profiles = getProfiles();
  const fallbackProfile = profiles.find((profile) => profile.name === "Idle");
  const fallbackEvaluation = fallbackProfile
    ? {
        activeProfile: fallbackProfile,
        candidateProfile: fallbackProfile,
        previousProfile: null,
        changed: false,
        reason: lastDashboardError ?? "Menunggu context pertama.",
        reasonDetails: [lastDashboardError ?? "Menunggu context pertama."],
        activeProfileConfidence: 0,
        candidateConfidence: 0,
        candidateSince: null,
        profileStabilityScore: 0,
        profileLockedUntil: null,
        logs: getProfileLogs(),
      }
    : null;

  return {
    context: latestContext,
    profile: latestProfile ?? fallbackEvaluation,
    manualProfile: getManualProfile(),
    profiles,
    workflows: getWorkflowRules(),
    workflowLogs: getWorkflowLogs(),
    actionLogs: [...getActionLogs(), ...getProfileLogs().map((log) => ({
      action: "profileChange",
      status: "success" as const,
      reason: `${log.from ?? "none"} -> ${log.to}: ${log.reason}`,
      createdAt: log.createdAt,
    }))].slice(-80),
    safety: getSafetySettings(),
    memoryInsights: getMemoryInsights(),
    memory: getMemory(),
    decisionSummary: latestDecisionSummary,
    error: lastDashboardError,
    updatedAt: new Date().toISOString(),
  };
}

export function updateDashboardSafety(input: Partial<SafetySettings>) {
  return updateSafetySettings(input);
}

export function setDashboardManualProfile(profileName: string | null) {
  setManualProfile(profileName);
  lastSampledAt = 0;
  lastAppliedProfileName = null;
  return getDashboardSnapshot();
}

export function updateDashboardPreference(input: {
  key: string;
  value: unknown;
}) {
  return updatePreference(input.key, input.value);
}

export function forgetDashboardMemory() {
  return forgetMemory();
}

export function exportDashboardMemory() {
  return exportMemory();
}

export function importDashboardMemory() {
  return importMemory();
}
