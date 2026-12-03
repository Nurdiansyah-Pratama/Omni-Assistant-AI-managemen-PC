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
  if (localOnly.length > 0) return localOnly[0];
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
  const stream = Boolean(onDelta);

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

  let response: Response;
  try {
    response = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: effectiveModel,
        stream,
        messages: [
          { role: "system", content: systemPrompt },
          ...input.messages,
        ],
        options: {
          temperature: 0.3,
          num_predict: 2048,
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

  if (stream && response.body && onDelta) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let fullText = "";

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
            message?: { content?: string };
            done?: boolean;
          };
          const delta = parsed.message?.content;
          if (typeof delta === "string" && delta) {
            fullText += delta;
            onDelta(delta);
          }
        } catch {
          // Ignore incomplete NDJSON line
        }
      }
    }

    const trimmed = fullText.trim();
    if (!trimmed) {
      throw new ProviderError(
        "request_failed",
        "Ollama tidak mengembalikan jawaban teks.",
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
    message?: { content?: string };
    error?: string;
  };

  if (payload?.error) {
    throw new ProviderError("request_failed", `Ollama: ${payload.error}`);
  }

  const message = payload?.message?.content?.trim();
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
  let tagsRes: Response;
  try {
    tagsRes = await fetch(`${baseUrl}/api/tags`, {
      method: "GET",
      signal: input.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    const bin = findOllamaBinary();
    const diskModels = readDiskOllamaModels();
    if (bin) {
      throw new ProviderError(
        "request_failed",
        `Ollama terpasang${diskModels.length ? ` (model: ${diskModels.slice(0, 3).join(", ")})` : ""}, tetapi server belum menyala. Klik "Jalankan Ollama" terlebih dahulu.`,
      );
    }
    throw new ProviderError(
      "request_failed",
      `Ollama offline di ${baseUrl}. Jalankan aplikasi Ollama terlebih dahulu.`,
    );
  }

  if (!tagsRes.ok) {
    throw classifyHttpError(
      tagsRes.status,
      `Ollama gagal diakses (${tagsRes.status}).`,
    );
  }

  const data = (await tagsRes.json().catch(() => ({}))) as {
    models?: Array<{ name?: string }>;
  };
  const installed = (data.models ?? [])
    .map((m) => m.name)
    .filter((name): name is string => Boolean(name));

  if (installed.length > 0) {
    const wanted = input.model.toLowerCase();
    const matched = installed.some(
      (name) =>
        name.toLowerCase() === wanted ||
        name.toLowerCase().startsWith(`${wanted}:`),
    );
    if (!matched) {
      throw new ProviderError(
        "model_not_available",
        `Model "${input.model}" belum di-pull di Ollama. Tersedia: ${installed.slice(0, 4).join(", ")}`,
      );
    }
  }

  return {
    provider: "ollama" as const,
    model: input.model,
    message: "OK",
    latencyMs: 0,
  };
}
