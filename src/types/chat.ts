import type { AiProvider } from "./vision";

export type MessageRole = "user" | "assistant";

export interface ExecutedToolAction {
  tool: string;
  summary: string;
  ok: boolean;
}

export interface ChatMessage {
  id: string;
  role: MessageRole;
  content: string;
  provider?: AiProvider | "local";
  model?: string;
  latencyMs?: number;
  toolActions?: ExecutedToolAction[];
  isStreaming?: boolean;
  statusText?: string;
  createdAt?: string;
}

export interface ChatRequest {
  requestId?: string;
  messages: Array<{ role: MessageRole; content: string }>;
  mode?: "general" | "coding" | "design";
  focus?: string;
}

export interface ChatStreamEvent {
  requestId: string;
  type: "delta" | "tool" | "status";
  delta?: string;
  status?: string;
  action?: ExecutedToolAction;
}

export type ChatResponse =
  | {
      ok: true;
      message: string;
      provider?: AiProvider | "local";
      model?: string;
      latencyMs?: number;
      fallbackUsed?: boolean;
      toolActions?: ExecutedToolAction[];
    }
  | {
      ok: false;
      error: {
        code:
          | "missing_api_key"
          | "invalid_messages"
          | "request_failed"
          | "aborted"
          | string;
        message: string;
      };
    };
