import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatMessage } from "../types/chat";
import type { VisionMode } from "../types/vision";

const STORAGE_KEY = "omni.chat.history.v1";
const AUTO_SPEAK_KEY = "omni.chat.autospeak.v1";
const MAX_PERSISTED_MESSAGES = 50;

function createWelcomeMessage(): ChatMessage {
  return {
    id: crypto.randomUUID(),
    role: "assistant",
    content:
      "Halo! Saya **Omni Assistant**. Sekarang saya mendukung **streaming real-time**, **konteks PC & aksi aman**, **input suara**, **Claude & Ollama Lokal**, serta perintah cepat seperti `/status`, `/ram`, `/clipboard`, atau `/help`.",
    createdAt: new Date().toISOString(),
  };
}

function loadInitialMessages(): ChatMessage[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [createWelcomeMessage()];
    const parsed = JSON.parse(raw) as ChatMessage[];
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return [createWelcomeMessage()];
    }
    return parsed
      .filter((m) => m && typeof m.content === "string" && m.role)
      .slice(-MAX_PERSISTED_MESSAGES)
      .map((m) => ({ ...m, isStreaming: false, statusText: undefined }));
  } catch {
    return [createWelcomeMessage()];
  }
}

function stripMarkdownForSpeech(text: string) {
  return text
    .replace(/```[\s\S]*?```/g, " kode terlampir. ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[#*_>~[\]()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function useChat() {
  const [messages, setMessages] = useState<ChatMessage[]>(loadInitialMessages);
  const [isReplying, setIsReplying] = useState(false);
  const [autoSpeak, setAutoSpeak] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(AUTO_SPEAK_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(
    null,
  );

  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const activeStreamRef = useRef<{
    requestId: string;
    assistantMsgId: string;
  } | null>(null);

  // Persist messages cleanly
  useEffect(() => {
    if (isReplying) return;
    try {
      const compact = messages
        .filter((m) => !m.isStreaming && m.content.trim())
        .slice(-MAX_PERSISTED_MESSAGES);
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(compact));
    } catch {
      // Ignore storage quota errors
    }
  }, [messages, isReplying]);

  useEffect(() => {
    try {
      window.localStorage.setItem(AUTO_SPEAK_KEY, autoSpeak ? "1" : "0");
    } catch {}
  }, [autoSpeak]);

  // Listen to Electron streaming chunks
  useEffect(() => {
    if (!window.assistant?.onChatStreamEvent) return;
    return window.assistant.onChatStreamEvent((event) => {
      const active = activeStreamRef.current;
      if (!active || active.requestId !== event.requestId) return;

      setMessages((current) =>
        current.map((msg) => {
          if (msg.id !== active.assistantMsgId) return msg;
          if (event.type === "delta" && event.delta) {
            return {
              ...msg,
              content: msg.content + event.delta,
              statusText: undefined,
            };
          }
          if (event.type === "status" && event.status) {
            return {
              ...msg,
              statusText: event.status,
            };
          }
          if (event.type === "tool" && event.action) {
            const existing = msg.toolActions ?? [];
            return {
              ...msg,
              toolActions: [...existing, event.action],
              statusText: undefined,
            };
          }
          return msg;
        }),
      );
    });
  }, []);

  const stopSpeaking = useCallback(() => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setSpeakingMessageId(null);
  }, []);

  const speakMessage = useCallback(
    (messageId: string, rawText: string) => {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) {
        return;
      }

      if (speakingMessageId === messageId) {
        stopSpeaking();
        return;
      }

      window.speechSynthesis.cancel();
      const clean = stripMarkdownForSpeech(rawText);
      if (!clean) return;

      const utterance = new SpeechSynthesisUtterance(clean.slice(0, 1200));
      const voices = window.speechSynthesis.getVoices();
      const idVoice = voices.find((v) => v.lang.toLowerCase().startsWith("id"));
      if (idVoice) {
        utterance.voice = idVoice;
        utterance.lang = idVoice.lang;
      } else {
        utterance.lang = "id-ID";
      }
      utterance.rate = 1.04;
      utterance.onend = () => setSpeakingMessageId(null);
      utterance.onerror = () => setSpeakingMessageId(null);

      setSpeakingMessageId(messageId);
      window.speechSynthesis.speak(utterance);
    },
    [speakingMessageId, stopSpeaking],
  );

  const stopGenerating = useCallback(() => {
    window.assistant?.abortChat?.();
  }, []);

  const clearMessages = useCallback(() => {
    stopGenerating();
    stopSpeaking();
    const fresh = [createWelcomeMessage()];
    setMessages(fresh);
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fresh));
    } catch {}
  }, [stopGenerating, stopSpeaking]);

  const sendMessage = useCallback(
    async (
      content: string,
      mode: VisionMode = "general",
      focus?: string,
    ) => {
      const trimmed = content.trim();
      if (!trimmed) return;

      if (trimmed.toLowerCase() === "/clear") {
        clearMessages();
        return;
      }

      const userMessage: ChatMessage = {
        id: crypto.randomUUID(),
        role: "user",
        content: trimmed,
        createdAt: new Date().toISOString(),
      };
      const assistantMsgId = crypto.randomUUID();
      const requestId = crypto.randomUUID();

      const historyPayload = [...messagesRef.current, userMessage].map((m) => ({
        role: m.role,
        content: m.content,
      }));

      activeStreamRef.current = { requestId, assistantMsgId };
      setMessages((current) => [
        ...current,
        userMessage,
        {
          id: assistantMsgId,
          role: "assistant",
          content: "",
          isStreaming: true,
          statusText: "Berpikir...",
          createdAt: new Date().toISOString(),
        },
      ]);
      setIsReplying(true);

      try {
        const response = window.assistant?.chatStream
          ? await window.assistant.chatStream({
              requestId,
              messages: historyPayload,
              mode,
              focus,
            })
          : window.assistant?.chat
            ? await window.assistant.chat({
                messages: historyPayload,
                mode,
                focus,
              })
            : {
                ok: false as const,
                error: {
                  code: "request_failed" as const,
                  message: "AI belum tersedia pada mode browser.",
                },
              };

        setMessages((current) =>
          current.map((msg) => {
            if (msg.id !== assistantMsgId) return msg;
            if (response.ok) {
              return {
                ...msg,
                content: response.message,
                provider: response.provider,
                model: response.model,
                latencyMs: response.latencyMs,
                toolActions: response.toolActions ?? msg.toolActions,
                isStreaming: false,
                statusText: undefined,
              };
            }
            const fallbackText =
              response.error.code === "aborted" && msg.content.trim()
                ? `${msg.content}\n\n_(Dihentikan)_`
                : response.error.message;
            return {
              ...msg,
              content: fallbackText,
              isStreaming: false,
              statusText: undefined,
            };
          }),
        );

        if (response.ok && autoSpeak) {
          speakMessage(assistantMsgId, response.message);
        }
      } catch {
        setMessages((current) =>
          current.map((msg) =>
            msg.id === assistantMsgId
              ? {
                  ...msg,
                  content:
                    "Terjadi error internal saat memproses chat. Coba lagi.",
                  isStreaming: false,
                  statusText: undefined,
                }
              : msg,
          ),
        );
      } finally {
        if (activeStreamRef.current?.requestId === requestId) {
          activeStreamRef.current = null;
        }
        setIsReplying(false);
      }
    },
    [autoSpeak, clearMessages, speakMessage],
  );

  const addAssistantMessage = useCallback((content: string) => {
    setMessages((current) => [
      ...current,
      {
        id: crypto.randomUUID(),
        role: "assistant",
        content,
        createdAt: new Date().toISOString(),
      },
    ]);
  }, []);

  return {
    messages,
    isReplying,
    autoSpeak,
    speakingMessageId,
    setAutoSpeak,
    speakMessage,
    stopSpeaking,
    stopGenerating,
    clearMessages,
    sendMessage,
    addAssistantMessage,
  };
}
