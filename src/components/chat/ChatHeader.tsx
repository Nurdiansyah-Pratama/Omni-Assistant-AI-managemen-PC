import type { AssistantTheme } from "../../types/assistantTheme";
import type { AssistantCharacterId } from "../../config/assistantCharacters";
import type { VisionProvider } from "../../types/vision";
import { OmniRobot } from "../assistant/OmniRobot";
import { ThemePicker } from "../assistant/ThemePicker";

interface ChatHeaderProps {
  onClose: () => void;
  onQuit: () => void;
  theme: AssistantTheme;
  characterId: AssistantCharacterId;
  characterName: string;
  selectedThemeId: string;
  onSelectTheme: (themeId: string) => void;
  onToggleCharacterPicker: () => void;
  onToggleSettings: () => void;
  visionProvider: VisionProvider;
  isVisionConfigured: boolean;
  visionStatusText: string;
  onToggleSystem: () => void;
  onToggleDashboard: () => void;
  autoSpeak: boolean;
  onToggleAutoSpeak: () => void;
  onClearChat: () => void;
}

export function ChatHeader({
  onClose,
  onQuit,
  theme,
  characterId,
  characterName,
  selectedThemeId,
  onSelectTheme,
  onToggleCharacterPicker,
  onToggleSettings,
  visionProvider,
  isVisionConfigured,
  visionStatusText,
  onToggleSystem,
  onToggleDashboard,
  autoSpeak,
  onToggleAutoSpeak,
  onClearChat,
}: ChatHeaderProps) {
  return (
    <header className="flex items-center justify-between border-b border-slate-200/80 px-3.5 py-2.5">
      <div className="flex min-w-0 items-center gap-2.5">
        <button
          type="button"
          onClick={onToggleCharacterPicker}
          className="grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-2xl bg-slate-900 ring-2 ring-transparent transition hover:ring-indigo-400"
          title="Klik untuk ganti karakter & skin warna"
          aria-label="Pilih karakter assistant"
        >
          <OmniRobot
            theme={theme}
            characterId={characterId}
            animated
            className="mt-2.5 h-12 w-auto"
          />
        </button>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <h1 className="truncate text-sm font-semibold text-slate-900">
              Omni Assistant
            </h1>
            <button
              type="button"
              onClick={onToggleCharacterPicker}
              className="shrink-0 rounded-full bg-indigo-50 px-1.5 py-0.5 text-[9px] font-semibold text-indigo-700 transition hover:bg-indigo-100"
              title="Ganti karakter"
            >
              {characterName} ▾
            </button>
          </div>
          <p className="flex items-center gap-1.5 truncate text-[11px] text-slate-500">
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                isVisionConfigured ? "bg-emerald-500" : "bg-amber-400"
              }`}
            />
            <span className="truncate">
              {visionStatusText ||
                (isVisionConfigured
                  ? `${visionProvider} siap`
                  : "AI Offline - Provider belum dikonfigurasi")}
            </span>
          </p>
          <div className="mt-1.5">
            <ThemePicker
              selectedThemeId={selectedThemeId}
              onSelect={onSelectTheme}
            />
          </div>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          onClick={onToggleAutoSpeak}
          className={`grid h-7 w-7 place-items-center rounded-lg text-xs transition ${
            autoSpeak
              ? "bg-indigo-100 text-indigo-700"
              : "text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          }`}
          aria-label="Auto bacakan jawaban"
          title={autoSpeak ? "Auto-Suara (TTS) Aktif" : "Aktifkan Auto-Suara (TTS)"}
        >
          {autoSpeak ? "🔊" : "🔇"}
        </button>
        <button
          type="button"
          onClick={onClearChat}
          className="grid h-7 place-items-center rounded-lg px-1.5 text-[10px] font-semibold text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          aria-label="Chat baru"
          title="Bersihkan riwayat & mulai chat baru"
        >
          Baru
        </button>
        <button
          type="button"
          onClick={onToggleDashboard}
          className="grid h-7 place-items-center rounded-lg px-1.5 text-[10px] font-semibold text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          aria-label="Automation dashboard"
          title="Automation dashboard"
        >
          Dash
        </button>
        <button
          type="button"
          onClick={onToggleSystem}
          className="grid h-7 place-items-center rounded-lg px-1.5 text-[10px] font-semibold text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          aria-label="Kontrol sistem ASUS"
          title="Kontrol sistem PC"
        >
          PC
        </button>
        <button
          type="button"
          onClick={onToggleSettings}
          className="grid h-7 place-items-center rounded-lg px-1.5 text-[10px] font-semibold text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          aria-label="Pengaturan AI Vision"
          title="Pengaturan AI & Model"
        >
          AI
        </button>
        <button
          type="button"
          onClick={onClose}
          className="grid h-7 w-7 place-items-center rounded-lg text-base text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          aria-label="Tutup panel chat"
          title="Kecilkan (Ctrl+Shift+Space)"
        >
          &minus;
        </button>
        <button
          type="button"
          onClick={onQuit}
          className="grid h-7 w-7 place-items-center rounded-lg text-base text-slate-500 hover:bg-red-50 hover:text-red-600"
          aria-label="Keluar dari aplikasi"
          title="Keluar"
        >
          &times;
        </button>
      </div>
    </header>
  );
}
