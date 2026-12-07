import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  classifyHttpError,
  getErrorDetail,
  ProviderError,
  type ChatProviderInput,
  type ChatProviderResult,
  type StreamCallback,
} from "./base_provider";
import { buildSystemPrompt } from "./prompt_builder";

export const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434";

export interface OllamaLocalStatus {
  installed: boolean;
  running: boolean;
  binaryPath: string | null;
  baseUrl: string;
  models: string[];
  recommendedModel: string | null;
}

function normalizeBaseUrl(raw?: string) {
  const trimmed = (raw ?? DEFAULT_OLLAMA_BASE_URL).trim().replace(/\/+$/, "");
  return trimmed || DEFAULT_OLLAMA_BASE_URL;
}

export function findOllamaBinary(): string | null {
  const candidates = [
    path.join(
      process.env.LOCALAPPDATA ?? "",
      "Programs",
      "Ollama",
      "ollama.exe",
    ),
    path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Ollama", "ollama.exe"),
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // ignore
    }
  }
  return null;
}

/**
 * Zero-spawn scan of Ollama's local manifest folder so Omni immediately knows
 * which offline models are already downloaded even when Ollama server is asleep.
 */
export function readDiskOllamaModels(): string[] {
  const baseDir = path.join(
    os.homedir(),
    ".ollama",
    "models",
    "manifests",
    "registry.ollama.ai",
  );
  const found: string[] = [];

  try {
    if (!fs.existsSync(baseDir)) return [];
    const namespaces = fs.readdirSync(baseDir, { withFileTypes: true });
    for (const ns of namespaces) {
      if (!ns.isDirectory()) continue;
      const nsPath = path.join(baseDir, ns.name);
      const repos = fs.readdirSync(nsPath, { withFileTypes: true });
      for (const repo of repos) {
        if (!repo.isDirectory()) continue;
        const repoPath = path.join(nsPath, repo.name);
        const tags = fs.readdirSync(repoPath, { withFileTypes: true });
        for (const tag of tags) {
          if (!tag.isFile()) continue;
          const prefix = ns.name === "library" ? "" : `${ns.name}/`;
          found.push(`${prefix}${repo.name}:${tag.name}`);
        }
      }
    }
  } catch {
    return [];
  }

  return Array.from(new Set(found));
}

function pickRecommendedModel(models: string[]): string | null {
  if (models.length === 0) return null;
  // Prefer true offline local models over ":cloud" proxy tags
  const localOnly = models.filter((m) => !m.toLowerCase().endsWith(":cloud"));
  if (localOnly.length > 0) {
    // Prefer fast non-thinking models on CPU laptops when available
    const fastLocal = localOnly.find(
      (m) => !/qwen3|deepseek-r1|qwq/i.test(m),
    );
    return fastLocal ?? localOnly[0];
  }
  return models[0];
}

async function fetchLiveOllamaTags(
  baseUrl: string,
  timeoutMs = 1500,
): Promise<string[] | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}/api/tags`, {
      method: "GET",
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => ({}))) as {
      models?: Array<{ name?: string }>;
    };
    return (data.models ?? [])
      .map((m) => m.name)
      .filter((name): name is string => Boolean(name));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function detectOllamaStatus(
  rawBaseUrl?: string,
): Promise<OllamaLocalStatus> {
  const baseUrl = normalizeBaseUrl(rawBaseUrl);
  const binaryPath = findOllamaBinary();
  const liveModels = await fetchLiveOllamaTags(baseUrl, 1500);

  if (liveModels !== null) {
    const diskModels = liveModels.length > 0 ? liveModels : readDiskOllamaModels();
    return {
      installed: true,
      running: true,
      binaryPath,
      baseUrl,
      models: diskModels,
      recommendedModel: pickRecommendedModel(diskModels),
    };
  }

  const diskModels = readDiskOllamaModels();
  return {
    installed: Boolean(binaryPath) || diskModels.length > 0,
    running: false,
    binaryPath,
    baseUrl,
    models: diskModels,
    recommendedModel: pickRecommendedModel(diskModels),
  };
}

export async function startOllamaService(
  rawBaseUrl?: string,
): Promise<OllamaLocalStatus> {
  const baseUrl = normalizeBaseUrl(rawBaseUrl);
  const current = await detectOllamaStatus(baseUrl);
  if (current.running) return current;

  const bin = current.binaryPath;
  if (!bin) {
    return current;
  }

  try {
    const child = spawn(bin, ["serve"], {
      detached: true,
      windowsHide: true,
      stdio: "ignore",
    });
    child.unref();
  } catch {
    return current;
  }

  // Wait up to 5 seconds for Ollama HTTP server to become responsive
  for (let i = 0; i < 10; i++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    const live = await fetchLiveOllamaTags(baseUrl, 900);
    if (live !== null) {
      const models = live.length > 0 ? live : readDiskOllamaModels();
      return {
        installed: true,
        running: true,
        binaryPath: bin,
        baseUrl,
        models,
        recommendedModel: pickRecommendedModel(models),
      };
    }
  }

  return detectOllamaStatus(baseUrl);
}

function matchInstalledModel(wanted: string, installed: string[]): string | null {
  if (installed.length === 0) return wanted;
  const w = wanted.trim().toLowerCase();
  const exact = installed.find(
    (name) =>
      name.toLowerCase() === w || name.toLowerCase().startsWith(`${w}:`),
  );
  if (exact) return exact;
  return pickRecommendedModel(installed);
}

export async function requestOllamaProvider(
  input: ChatProviderInput,
  onDelta?: StreamCallback,
): Promise<ChatProviderResult> {
  const startedAt = Date.now();
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  const useStream = true;

  // Auto-start local Ollama server if installed on localhost and currently asleep
  let liveModels = await fetchLiveOllamaTags(baseUrl, 1200);
  if (liveModels === null && /127\.0\.0\.1|localhost/i.test(baseUrl)) {
    const started = await startOllamaService(baseUrl);
    if (started.running) {
      liveModels = started.models;
    }
  }

  const effectiveModel =
    liveModels && liveModels.length > 0
      ? (matchInstalledModel(input.model, liveModels) ?? input.model)
      : input.model;

  const systemPrompt =
    input.systemPromptOverride ??
    buildSystemPrompt({
      mode: input.mode,
      focus: input.focus,
      provider: "ollama",
      model: effectiveModel,
      liveContextSummary: input.liveContextSummary,
      memoryNotes: input.memoryNotes,
      enableTools: input.enableTools,
    });

  const isThinkingModel = /qwen3|deepseek-r1|qwq/i.test(effectiveModel);

  let response: Response;
  try {
    response = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: effectiveModel,
        stream: useStream,
        keep_alive: "10m",
        messages: [
          { role: "system", content: systemPrompt },
          ...input.messages,
        ],
        options: {
          temperature: 0.25,
          num_ctx: 4096,
          num_predict: isThinkingModel ? 2048 : 768,
        },
      }),
      signal: input.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    throw new ProviderError(
      "request_failed",
      `Tidak bisa terhubung ke Ollama di ${baseUrl}. Pastikan Ollama berjalan.`,
    );
  }

  if (!response.ok) {
    const payload = (await response.json().catch(() => undefined)) as unknown;
    const detail = getErrorDetail(payload);
    throw classifyHttpError(
      response.status,
      detail
        ? `Ollama menolak request: ${detail}`
        : `Ollama error HTTP ${response.status}.`,
    );
  }

  const stripInlineThink = (raw: string) =>
    raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();

  if (useStream && response.body) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let fullText = "";
    let inInlineThink = false;
    let notifiedThinking = false;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        try {
          const parsed = JSON.parse(line) as {
            message?: { content?: string; thinking?: string };
            done?: boolean;
          };
          if (
            !notifiedThinking &&
            typeof parsed.message?.thinking === "string" &&
            parsed.message.thinking.length > 0
          ) {
            notifiedThinking = true;
            input.onStatus?.(
              `Ollama (${effectiveModel}) sedang berpikir (CPU lokal)...`,
            );
          }
          const delta = parsed.message?.content;
          if (typeof delta === "string" && delta) {
            fullText += delta;
            // Suppress any inline <think>...</think> blocks from leaking into streamed chat
            if (delta.includes("<think>")) inInlineThink = true;
            if (!inInlineThink) {
              onDelta?.(delta);
            } else if (delta.includes("</think>")) {
              inInlineThink = false;
              const after = delta.split("</think>").slice(1).join("</think>");
              if (after) onDelta?.(after);
            }
          }
        } catch {
          // Ignore incomplete NDJSON line
        }
      }
    }

    const trimmed = stripInlineThink(fullText);
    if (!trimmed) {
      throw new ProviderError(
        "request_failed",
        isThinkingModel
          ? `Ollama (${effectiveModel}) kehabisan batas token saat berpikir. Gunakan pertanyaan lebih singkat atau pasang model non-thinking yang jauh lebih cepat di CPU seperti 'qwen2.5:3b' (ollama pull qwen2.5:3b).`
          : "Ollama tidak mengembalikan jawaban teks.",
      );
    }

    return {
      provider: "ollama",
      model: effectiveModel,
      message: trimmed,
      latencyMs: Date.now() - startedAt,
    };
  }

  const payload = (await response.json().catch(() => undefined)) as {
    message?: { content?: string; thinking?: string };
    error?: string;
  };

  if (payload?.error) {
    throw new ProviderError("request_failed", `Ollama: ${payload.error}`);
  }

  const message = stripInlineThink(payload?.message?.content ?? "");
  if (!message) {
    throw new ProviderError(
      "request_failed",
      "Ollama tidak mengembalikan jawaban teks.",
    );
  }

  return {
    provider: "ollama",
    model: effectiveModel,
    message,
    latencyMs: Date.now() - startedAt,
  };
}

export async function testOllamaProvider(input: {
  baseUrl?: string;
  model: string;
  signal: AbortSignal;
}) {
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  let installed = await fetchLiveOllamaTags(baseUrl, 2000);

  // If Ollama is installed locally but server isn't running yet, wake it automatically!
  if (installed === null && /127\.0\.0\.1|localhost/i.test(baseUrl)) {
    const started = await startOllamaService(baseUrl);
    if (started.running) {
      installed = started.models;
    }
  }

  if (installed === null) {
    const bin = findOllamaBinary();
    const diskModels = readDiskOllamaModels();
    if (bin) {
      throw new ProviderError(
        "request_failed",
        `Ollama terpasang${diskModels.length ? ` (model: ${diskModels.slice(0, 3).join(", ")})` : ""}, tetapi gagal dinyalakan otomatis. Buka aplikasi Ollama lalu klik Test lagi.`,
      );
    }
    throw new ProviderError(
      "request_failed",
      `Ollama offline di ${baseUrl}. Pasang atau jalankan aplikasi Ollama terlebih dahulu.`,
    );
  }

  let resolvedModel = input.model;
  if (installed.length > 0) {
    const matched = matchInstalledModel(input.model, installed);
    if (matched) {
      resolvedModel = matched;
    } else {
      throw new ProviderError(
        "model_not_available",
        `Model "${input.model}" belum di-pull di Ollama. Tersedia: ${installed.slice(0, 4).join(", ")}`,
      );
    }
  }

  return {
    provider: "ollama" as const,
    model: resolvedModel,
    message: "OK",
    latencyMs: 0,
  };
}
