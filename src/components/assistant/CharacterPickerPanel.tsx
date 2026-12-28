import {
  assistantCharacters,
  type AssistantCharacterId,
} from "../../config/assistantCharacters";
import { assistantThemes } from "../../config/assistantThemes";
import type { AssistantTheme } from "../../types/assistantTheme";
import type { MediaDanceState } from "../../types/mediaDance";
import { OmniRobot } from "./OmniRobot";

interface CharacterPickerPanelProps {
  selectedCharacterId: AssistantCharacterId;
  onSelectCharacter: (characterId: AssistantCharacterId) => void;
  theme: AssistantTheme;
  selectedThemeId: string;
  onSelectTheme: (themeId: string) => void;
  mediaDance: MediaDanceState;
  onToggleMusicDance: (enabled: boolean) => void;
  onClose: () => void;
}

export function CharacterPickerPanel({
  selectedCharacterId,
  onSelectCharacter,
  theme,
  selectedThemeId,
  onSelectTheme,
  mediaDance,
  onToggleMusicDance,
  onClose,
}: CharacterPickerPanelProps) {
  return (
    <section className="max-h-[430px] overflow-y-auto border-b border-slate-200 bg-slate-50 px-4 py-3">
      <div className="mb-3 flex items-center justify-between">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            Pilih Karakter &amp; Skin Warna
          </h2>
          <p className="text-[11px] text-slate-500">
            Semua karakter menggunakan 5 skin warna klasik secara real-time.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg px-2 py-1 text-xs text-slate-500 hover:bg-slate-200"
        >
          Tutup
        </button>
      </div>

      {/* 5 Character Cards Grid */}
      <div className="grid grid-cols-3 gap-2">
        {assistantCharacters.map((item) => {
          const isSelected = item.id === selectedCharacterId;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectCharacter(item.id)}
              aria-pressed={isSelected}
              className={`group flex flex-col items-center rounded-2xl border p-2 text-center transition ${
                isSelected
                  ? "border-indigo-500 bg-indigo-50/80 ring-2 ring-indigo-200"
                  : "border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50"
              }`}
            >
              <div className="grid h-20 w-full place-items-center overflow-hidden rounded-xl bg-slate-900/95 p-1">
                <OmniRobot
                  theme={theme}
                  characterId={item.id}
                  animated={isSelected}
                  activity={
                    isSelected && mediaDance.enabled && mediaDance.dancing
                      ? "dancing"
                      : "idle"
                  }
                  danceTempo={mediaDance.tempoScale}
                  danceBpm={mediaDance.bpm}
                  grooveStyle={mediaDance.grooveStyle}
                  className="h-[72px] w-auto transition-transform duration-200 group-hover:scale-105"
                />
              </div>
              <span className="mt-1.5 text-xs font-semibold text-slate-800">
                {item.name}
              </span>
              <span className="text-[9px] leading-tight text-slate-500">
                {item.tagline}
              </span>
            </button>
          );
        })}
      </div>

      {/* Existing 5 Classic Color Skins */}
      <div className="mt-3 rounded-xl border border-slate-200 bg-white p-2.5">
        <p className="mb-1.5 text-[10px] font-semibold text-slate-600">
          Skin Warna (Klasik)
        </p>
        <div className="flex flex-wrap items-center gap-1.5">
          {assistantThemes.map((skin) => {
            const isSelected = skin.id === selectedThemeId;
            return (
              <button
                key={skin.id}
                type="button"
                onClick={() => onSelectTheme(skin.id)}
                aria-pressed={isSelected}
                className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-medium transition ${
                  isSelected
                    ? "border-slate-800 bg-slate-900 text-white shadow-sm"
                    : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                }`}
              >
                <span
                  className="h-3 w-3 rounded-full border border-white/80"
                  style={{ backgroundColor: skin.accent }}
                />
                <span>{skin.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Music Dance Mode Toggle */}
      <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-2.5">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold text-slate-800">
            🎵 Mode Joget Musik Otomatis
          </p>
          <p className="truncate text-[10px] text-slate-500">
            {mediaDance.enabled && mediaDance.dancing && mediaDance.title
              ? `${mediaDance.grooveLabel} (~${mediaDance.bpm} BPM) · ${mediaDance.title}`
              : "Gerakan otomatis menyesuaikan beat (Mellow, Reggae, Pop, Dangdut, DJ)."}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={mediaDance.enabled}
          onClick={() => onToggleMusicDance(!mediaDance.enabled)}
          className={`shrink-0 rounded-full px-3 py-1 text-[10px] font-semibold transition ${
            mediaDance.enabled
              ? "bg-emerald-600 text-white shadow-sm hover:bg-emerald-700"
              : "bg-slate-200 text-slate-600 hover:bg-slate-300"
          }`}
        >
          {mediaDance.enabled ? "ON" : "OFF"}
        </button>
      </div>
    </section>
  );
}
