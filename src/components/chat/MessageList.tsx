import { useEffect, useRef } from "react";
import type { ChatMessage } from "../../types/chat";
import { MessageBubble } from "./MessageBubble";

interface MessageListProps {
  messages: ChatMessage[];
  isReplying: boolean;
  speakingMessageId: string | null;
  onSpeakMessage: (messageId: string, content: string) => void;
  onQuickPrompt: (prompt: string) => void;
}

const quickStarters = [
  { label: "Cek Status PC", prompt: "/status" },
  { label: "Baterai 100% → 1 Jam → Balanced", prompt: "/auto kalau baterai 100% biarkan 1 jam lalu pindah ke balanced mode" },
  { label: "Jadwal Otomatis", prompt: "/tasks" },
  { label: "Ringankan RAM", prompt: "/ram" },
  { label: "Perintah (/help)", prompt: "/help" },
];

export function MessageList({
  messages,
  isReplying,
  speakingMessageId,
  onSpeakMessage,
  onQuickPrompt,
}: MessageListProps) {
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isReplying]);

  const showStarters = messages.length <= 1 && !isReplying;

  return (
    <section
      className="flex-1 space-y-3 overflow-y-auto px-3.5 py-3"
      aria-live="polite"
    >
      {messages.map((message) => (
        <MessageBubble
          key={message.id}
          message={message}
          isSpeaking={speakingMessageId === message.id}
          onSpeak={onSpeakMessage}
        />
      ))}

      {showStarters && (
        <div className="pt-1">
          <p className="mb-1.5 text-[10px] font-medium text-slate-400">
            Aksi Cepat (bisa langsung jalan offline):
          </p>
          <div className="flex flex-wrap gap-1.5">
            {quickStarters.map((item) => (
              <button
                key={item.prompt}
                type="button"
                onClick={() => onQuickPrompt(item.prompt)}
                className="rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-600 shadow-sm transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div ref={endRef} />
    </section>
  );
}
