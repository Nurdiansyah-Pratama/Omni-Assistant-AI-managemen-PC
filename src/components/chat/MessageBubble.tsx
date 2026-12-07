import { memo, useState } from "react";
import type { ChatMessage } from "../../types/chat";
import { MarkdownContent } from "./MarkdownContent";

interface MessageBubbleProps {
  message: ChatMessage;
  isSpeaking?: boolean;
  onSpeak?: (messageId: string, content: string) => void;
}

function formatProviderName(provider?: ChatMessage["provider"]) {
  if (!provider) return null;
  if (provider === "openai") return "OpenAI";
  if (provider === "gemini") return "Gemini";
  if (provider === "anthropic") return "Claude";
  if (provider === "groq") return "Groq";
  if (provider === "openrouter") return "OpenRouter";
  if (provider === "huggingface") return "HF";
  if (provider === "ollama") return "Ollama";
  if (provider === "local") return "Omni Lokal";
  return provider;
}

function MessageBubbleComponent({
  message,
  isSpeaking = false,
  onSpeak,
}: MessageBubbleProps) {
  const isUser = message.role === "user";
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard.writeText(message.content).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    });
  };

  const providerName = formatProviderName(message.provider);

  return (
    <div className={`flex ${isUser ? "justify-end" : "justify-start"}`}>
      <div
        className={`group max-w-[88%] rounded-2xl px-3.5 py-2.5 text-sm shadow-sm ${
          isUser
            ? "rounded-br-md bg-indigo-600 text-white"
            : "rounded-bl-md border border-slate-200/70 bg-slate-50 text-slate-800"
        }`}
      >
        {/* Executed Agentic Tool Badges */}
        {!isUser && message.toolActions && message.toolActions.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1">
            {message.toolActions.map((act, idx) => (
              <span
                key={`${act.tool}-${idx}`}
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                  act.ok
                    ? "bg-emerald-100/90 text-emerald-800"
                    : "bg-amber-100/90 text-amber-800"
                }`}
                title={act.tool}
              >
                <span>{act.ok ? "✓" : "!"}</span>
                <span>{act.summary}</span>
              </span>
            ))}
          </div>
        )}

        {/* Active streaming or tool status */}
        {!isUser && message.isStreaming && !message.content && (
          <div className="flex items-center gap-2 py-0.5 text-xs text-slate-500">
            <span className="flex gap-1">
              {[0, 1, 2].map((dot) => (
                <span
                  key={dot}
                  className="h-1.5 w-1.5 animate-bounce rounded-full bg-indigo-400"
                  style={{ animationDelay: `${dot * 120}ms` }}
                />
              ))}
            </span>
            <span>{message.statusText || "Berpikir..."}</span>
          </div>
        )}

        {message.content && (
          <MarkdownContent content={message.content} isUser={isUser} />
        )}

        {!isUser && message.isStreaming && message.content && (
          <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse rounded-sm bg-indigo-500 align-middle" />
        )}

        {/* Assistant Message Footer: Provider info + Copy + Speak */}
        {!isUser && !message.isStreaming && message.content && (
          <div className="mt-2 flex items-center justify-between gap-2 border-t border-slate-200/60 pt-1.5 text-[10px] text-slate-400">
            <div className="truncate">
              {providerName && (
                <span>
                  {providerName}
                  {message.model && message.provider !== "local"
                    ? ` · ${message.model}`
                    : ""}
                  {message.latencyMs
                    ? ` · ${(message.latencyMs / 1000).toFixed(1)}s`
                    : ""}
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {onSpeak && (
                <button
                  type="button"
                  onClick={() => onSpeak(message.id, message.content)}
                  className={`rounded px-1.5 py-0.5 transition ${
                    isSpeaking
                      ? "bg-indigo-100 font-semibold text-indigo-700"
                      : "hover:bg-slate-200/80 hover:text-slate-700"
                  }`}
                  title={isSpeaking ? "Hentikan suara" : "Bacakan jawaban"}
                >
                  {isSpeaking ? "Stop" : "Suara"}
                </button>
              )}
              <button
                type="button"
                onClick={handleCopy}
                className="rounded px-1.5 py-0.5 transition hover:bg-slate-200/80 hover:text-slate-700"
                title="Salin jawaban"
              >
                {copied ? "Tersalin" : "Salin"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export const MessageBubble = memo(MessageBubbleComponent);
