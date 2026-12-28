import { memo } from "react";
import type { AssistantTheme } from "../../types/assistantTheme";
import type { AssistantCharacterId } from "../../config/assistantCharacters";
import type { MediaDanceState } from "../../types/mediaDance";
import { AssistantSpeechBubble } from "./AssistantSpeechBubble";
import { OmniRobot } from "./OmniRobot";

const glowClassByThemeId: Record<string, string> = {
  blue: "omni-character-glow-blue",
  yellow: "omni-character-glow-yellow",
  violet: "omni-character-glow-violet",
  red: "omni-character-glow-red",
  green: "omni-character-glow-green",
};

interface AssistantCharacterProps {
  onClick: () => void;
  theme: AssistantTheme;
  characterId: AssistantCharacterId;
  characterName: string;
  message: string;
  isAnalyzing: boolean;
  onAnalyzeScreen: () => void;
  mediaDance: MediaDanceState;
}

function AssistantCharacterComponent({
  onClick,
  theme,
  characterId,
  characterName,
  message,
  isAnalyzing,
  onAnalyzeScreen,
  mediaDance,
}: AssistantCharacterProps) {
  const isDancing = !isAnalyzing && mediaDance.enabled && mediaDance.dancing;
  const activity = isAnalyzing ? "thinking" : isDancing ? "dancing" : "idle";
  const grooveStyle = mediaDance.grooveStyle ?? "pop";
  const grooveLabel = mediaDance.grooveLabel || "Groove Pop";
  const nowPlayingLabel = mediaDance.title.trim() || grooveLabel;
  const nowPlayingTooltip = isDancing
    ? `🎵 ${nowPlayingLabel}${mediaDance.artist ? ` — ${mediaDance.artist}` : ""} · ${grooveLabel} (~${mediaDance.bpm || 100} BPM)${mediaDance.sourceApp ? ` (${mediaDance.sourceApp})` : ""} · Klik untuk buka ${characterName}`
    : `Buka ${characterName} Assistant`;

  return (
    <div className="flex h-full w-full flex-col p-1 select-none">
      <div
        className="drag-region mx-auto mt-1 flex h-5 w-16 cursor-move items-center justify-center rounded-full bg-slate-950/85 shadow-lg transition-all duration-200 hover:bg-slate-900"
        title="Seret untuk memindahkan Omni"
      >
        <span className="h-0.5 w-7 rounded-full bg-white/60" />
      </div>
      <div className="flex min-h-0 flex-1 items-end justify-end gap-1">
        <AssistantSpeechBubble
          message={message}
          isAnalyzing={isAnalyzing}
          onAnalyzeScreen={onAnalyzeScreen}
        />
        <button
          type="button"
          onClick={onClick}
          title={nowPlayingTooltip}
          className="no-drag omni-character-button group flex h-full min-w-0 flex-1 flex-col items-center justify-end rounded-3xl focus:outline-none focus-visible:ring-4 focus-visible:ring-cyan-300"
          aria-label={nowPlayingTooltip}
        >
          <span className="relative flex min-h-0 flex-1 items-end justify-center">
            <span
              className={`pointer-events-none absolute bottom-1 h-28 w-28 rounded-full transition-colors duration-500 ${
                isDancing
                  ? `omni-dance-aura omni-dance-aura-${grooveStyle} opacity-80`
                  : "opacity-55"
              } ${glowClassByThemeId[theme.id] ?? "omni-character-glow-blue"}`}
            />
            <OmniRobot
              theme={theme}
              characterId={characterId}
              animated
              activity={activity}
              danceTempo={mediaDance.tempoScale}
              danceBpm={mediaDance.bpm}
              grooveStyle={grooveStyle}
              className="omni-float relative h-[135px] w-auto origin-bottom transition-transform duration-200"
            />
          </span>
          <span className="mb-1 flex max-w-[152px] items-center gap-1.5 rounded-full bg-slate-950/90 px-3 py-1 text-[11px] font-medium text-white shadow-lg transition-all duration-200 group-hover:bg-slate-900 group-hover:shadow-cyan-500/20 group-hover:shadow-md">
            {isDancing ? (
              <>
                <span
                  className={`omni-eq-mini omni-eq-${grooveStyle}`}
                  aria-hidden="true"
                >
                  <span className="omni-eq-bar omni-eq-bar-1" />
                  <span className="omni-eq-bar omni-eq-bar-2" />
                  <span className="omni-eq-bar omni-eq-bar-3" />
                </span>
                <span className="truncate">{nowPlayingLabel}</span>
              </>
            ) : (
              <span>Tanya {characterName}</span>
            )}
          </span>
        </button>
      </div>
    </div>
  );
}

export const AssistantCharacter = memo(AssistantCharacterComponent);
