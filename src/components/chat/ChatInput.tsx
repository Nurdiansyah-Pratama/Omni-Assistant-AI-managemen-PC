import { FormEvent, useRef, useState } from "react";

interface ChatInputProps {
  disabled: boolean;
  onSend: (content: string) => void;
  onStop?: () => void;
}

export function ChatInput({ disabled, onSend, onStop }: ChatInputProps) {
  const [value, setValue] = useState("");
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [voiceNotice, setVoiceNotice] = useState("");
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const content = value.trim();

    if (!content || disabled) return;

    onSend(content);
    setValue("");
    setVoiceNotice("");
  };

  const handlePasteClipboard = async () => {
    try {
      const clip = window.assistant?.readClipboard
        ? await window.assistant.readClipboard()
        : await navigator.clipboard.readText();
      const trimmed = clip.trim();
      if (!trimmed) {
        setVoiceNotice("Clipboard kosong.");
        return;
      }
      setValue((prev) =>
        prev.trim()
          ? `${prev}\n\nTeks clipboard:\n${trimmed}`
          : `Bantu saya dengan teks dari clipboard ini:\n\n${trimmed}`,
      );
      setVoiceNotice("");
    } catch {
      setVoiceNotice("Tidak dapat membaca clipboard.");
    }
  };

  const toggleVoiceRecording = async () => {
    if (isTranscribing) return;

    if (isRecording && mediaRecorderRef.current) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
      return;
    }

    setVoiceNotice("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : "audio/webm";
      const recorder = new MediaRecorder(stream, { mimeType });
      chunksRef.current = [];

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, { type: mimeType });
        if (blob.size < 200) {
          setVoiceNotice("Rekaman terlalu singkat.");
          return;
        }

        setIsTranscribing(true);
        const reader = new FileReader();
        reader.onloadend = async () => {
          try {
            const base64 = String(reader.result ?? "");
            if (!window.assistant?.transcribeAudio) {
              setVoiceNotice("Transkripsi suara hanya tersedia di aplikasi desktop.");
              return;
            }
            const res = await window.assistant.transcribeAudio({
              audioBase64: base64,
              mimeType,
            });
            if (res.ok && res.text) {
              setValue((prev) =>
                prev.trim() ? `${prev.trim()} ${res.text}` : res.text!,
              );
              setVoiceNotice("");
            } else {
              setVoiceNotice(res.error || "Suara tidak terbaca.");
            }
          } catch {
            setVoiceNotice("Gagal mentranskripsi suara.");
          } finally {
            setIsTranscribing(false);
          }
        };
        reader.readAsDataURL(blob);
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
    } catch {
      setVoiceNotice("Izin mikrofon ditolak atau mikrofon tidak ditemukan.");
    }
  };

  return (
    <form onSubmit={handleSubmit} className="border-t border-slate-200/80 px-3 py-2.5">
      {voiceNotice && (
        <p className="mb-1.5 text-[10px] font-medium text-amber-600">
          {voiceNotice}
        </p>
      )}
      <div className="flex items-end gap-1.5 rounded-2xl bg-slate-100 p-1.5 pl-2.5">
        <button
          type="button"
          onClick={handlePasteClipboard}
          disabled={disabled}
          className="grid h-9 w-8 shrink-0 place-items-center rounded-xl text-xs text-slate-500 transition hover:bg-slate-200 hover:text-slate-800 disabled:opacity-40"
          title="Sisipkan teks dari Clipboard (Ctrl+Shift+V)"
          aria-label="Baca clipboard"
        >
          📋
        </button>
        <button
          type="button"
          onClick={toggleVoiceRecording}
          disabled={disabled || isTranscribing}
          className={`grid h-9 w-8 shrink-0 place-items-center rounded-xl text-xs transition disabled:opacity-40 ${
            isRecording
              ? "animate-pulse bg-red-500 text-white shadow-sm"
              : isTranscribing
                ? "bg-amber-100 text-amber-700"
                : "text-slate-500 hover:bg-slate-200 hover:text-slate-800"
          }`}
          title={
            isRecording
              ? "Klik untuk berhenti merekam"
              : isTranscribing
                ? "Mentranskripsi suara..."
                : "Input suara (STT via Gemini/OpenAI)"
          }
          aria-label="Rekam suara"
        >
          {isRecording ? "■" : isTranscribing ? "…" : "🎤"}
        </button>
        <textarea
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
          rows={1}
          placeholder={
            isRecording
              ? "Mendengarkan... klik ■ untuk selesai"
              : "Tulis pesan atau /help..."
          }
          className="max-h-24 min-h-9 flex-1 resize-none bg-transparent py-2 text-xs text-slate-800 outline-none placeholder:text-slate-400"
          aria-label="Pesan"
        />
        {disabled && onStop ? (
          <button
            type="button"
            onClick={onStop}
            className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-rose-600 text-xs font-bold text-white transition hover:bg-rose-700"
            aria-label="Hentikan jawaban"
            title="Hentikan generasi"
          >
            ■
          </button>
        ) : (
          <button
            type="submit"
            disabled={disabled || !value.trim()}
            className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-indigo-600 text-white transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-40"
            aria-label="Kirim pesan"
            title="Kirim pesan (Enter)"
          >
            <span aria-hidden="true">&uarr;</span>
          </button>
        )}
      </div>
    </form>
  );
}
