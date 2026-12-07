import type { NativeImage } from "electron";
import type { VisionSettings } from "./visionSettings";
import { logAiEvent } from "./ai/ai_logger";
import { DEFAULT_OLLAMA_BASE_URL } from "./ai/ollama_provider";

export type VisionMode = "general" | "coding" | "design";
export type VisionCapableProvider = "openai" | "gemini" | "anthropic" | "ollama";

const modeInstructions: Record<VisionMode, string> = {
  general:
    "Jelaskan apa yang terlihat, informasi penting, dan maksimal tiga saran praktis.",
  coding:
    "Fokus pada editor, terminal, pesan error, kode, dan langkah debugging. Jangan mengarang teks yang tidak terbaca.",
  design:
    "Fokus pada hierarki visual, alignment, spacing, warna, tipografi, aksesibilitas, dan maksimal tiga perbaikan paling berdampak.",
};

function buildPrompt(mode: VisionMode, userPrompt?: string) {
  return [
    "Kamu adalah Omni, asisten desktop yang menganalisis satu screenshot yang secara eksplisit dibagikan pengguna.",
    "Jawab dalam Bahasa Indonesia, ringkas, konkret, dan ramah.",
    "Jangan mengklaim telah mengklik, mengetik, mengubah file, atau melakukan tindakan pada komputer.",
    "Jangan menebak data sensitif atau teks yang tidak jelas. Sebutkan keterbatasan bila gambar tidak cukup.",
    modeInstructions[mode],
    userPrompt?.trim() ? `Permintaan pengguna: ${userPrompt.trim()}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function getDataUrl(image: NativeImage) {
  const size = image.getSize();
  const resized =
    size.width > 1600
      ? image.resize({ width: 1600, quality: "good" })
      : image;

  return `data:image/jpeg;base64,${resized.toJPEG(82).toString("base64")}`;
}

function getErrorMessage(payload: unknown, fallback: string) {
  if (
    payload &&
    typeof payload === "object" &&
    "error" in payload &&
    payload.error &&
    typeof payload.error === "object" &&
    "message" in payload.error &&
    typeof payload.error.message === "string"
  ) {
    return payload.error.message;
  }
  if (
    payload &&
    typeof payload === "object" &&
    "error" in payload &&
    typeof payload.error === "string"
  ) {
    return payload.error;
  }

  return fallback;
}

async function analyzeWithOpenAI(
  image: NativeImage,
  prompt: string,
  settings: VisionSettings,
) {
  if (!settings.openaiApiKey) {
    throw new Error("API key OpenAI belum dikonfigurasi.");
  }

  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${settings.openaiApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: settings.openaiModel,
      input: [
        {
          role: "user",
          content: [
            { type: "input_text", text: prompt },
            {
              type: "input_image",
              image_url: getDataUrl(image),
              detail: "high",
            },
          ],
        },
      ],
      max_output_tokens: 1200,
    }),
  });
  const payload = (await response.json().catch(() => undefined)) as {
    output_text?: string;
    output?: Array<{
      type?: string;
      content?: Array<{ type?: string; text?: string }>;
    }>;
  };

  if (!response.ok) {
    throw new Error(
      getErrorMessage(payload, `OpenAI gagal dengan status ${response.status}.`),
    );
  }

  const text =
    payload?.output_text ??
    payload?.output
      ?.flatMap((item) => item.content ?? [])
      .find((item) => item.type === "output_text")?.text;

  if (!text) throw new Error("OpenAI tidak mengembalikan hasil analisis.");
  return text;
}

async function analyzeWithGemini(
  image: NativeImage,
  prompt: string,
  settings: VisionSettings,
) {
  if (!settings.geminiApiKey) {
    throw new Error("API key Gemini belum dikonfigurasi.");
  }

  const base64Image = getDataUrl(image).split(",")[1];
  const model = encodeURIComponent(settings.geminiModel);
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": settings.geminiApiKey,
      },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [
              {
                inline_data: {
                  mime_type: "image/jpeg",
                  data: base64Image,
                },
              },
              { text: prompt },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 1200,
        },
      }),
    },
  );
  const payload = (await response.json().catch(() => undefined)) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string; thought?: boolean }> };
    }>;
  };

  if (!response.ok) {
    throw new Error(
      getErrorMessage(payload, `Gemini gagal dengan status ${response.status}.`),
    );
  }

  const text = payload?.candidates?.[0]?.content?.parts
    ?.filter((part) => !part.thought)
    .map((part) => part.text ?? "")
    .join("")
    .trim();

  if (!text) throw new Error("Gemini tidak mengembalikan hasil analisis.");
  return text;
}

async function analyzeWithAnthropic(
  image: NativeImage,
  prompt: string,
  settings: VisionSettings,
) {
  if (!settings.anthropicApiKey) {
    throw new Error("API key Anthropic Claude belum dikonfigurasi.");
  }

  const base64Image = getDataUrl(image).split(",")[1];
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": settings.anthropicApiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: settings.anthropicModel,
      max_tokens: 1200,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image",
              source: {
                type: "base64",
                media_type: "image/jpeg",
                data: base64Image,
              },
            },
            {
              type: "text",
              text: prompt,
            },
          ],
        },
      ],
    }),
  });

  const payload = (await response.json().catch(() => undefined)) as {
    content?: Array<{ type?: string; text?: string }>;
  };

  if (!response.ok) {
    throw new Error(
      getErrorMessage(payload, `Claude gagal dengan status ${response.status}.`),
    );
  }

  const text = payload?.content
    ?.filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("")
    .trim();

  if (!text) throw new Error("Claude tidak mengembalikan hasil analisis.");
  return text;
}

async function analyzeWithOllama(
  image: NativeImage,
  prompt: string,
  settings: VisionSettings,
) {
  const baseUrl = (settings.ollamaBaseUrl || DEFAULT_OLLAMA_BASE_URL).replace(/\/+$/, "");
  const base64Image = getDataUrl(image).split(",")[1];
  const response = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: settings.ollamaModel,
      stream: false,
      messages: [
        {
          role: "user",
          content: prompt,
          images: [base64Image],
        },
      ],
    }),
  });

  const payload = (await response.json().catch(() => undefined)) as {
    message?: { content?: string };
    error?: string;
  };

  if (!response.ok || payload?.error) {
    throw new Error(
      getErrorMessage(
        payload,
        `Ollama vision gagal (${response.status}). Pastikan model mendukung vision (mis. qwen2.5vl / llama3.2-vision).`,
      ),
    );
  }

  const text = payload?.message?.content?.trim();
  if (!text) throw new Error("Ollama tidak mengembalikan hasil analisis.");
  return text;
}

export async function analyzeScreenshot(input: {
  image: NativeImage;
  mode: VisionMode;
  userPrompt?: string;
  settings: VisionSettings;
}): Promise<{ analysis: string; provider: VisionCapableProvider }> {
  const prompt = buildPrompt(input.mode, input.userPrompt);
  const candidates = getVisionCandidates(input.settings);

  logAiEvent("vision_request", {
    provider: input.settings.provider,
    mode: input.mode,
    candidates,
  });

  if (!candidates.length) {
    throw new Error(
      "Provider ini tidak mendukung vision atau belum dikonfigurasi. Gunakan OpenAI, Gemini, Claude, atau Ollama vision.",
    );
  }

  let lastError: Error | null = null;

  for (const provider of candidates) {
    try {
      const analysis =
        provider === "gemini"
          ? await analyzeWithGemini(input.image, prompt, input.settings)
          : provider === "anthropic"
            ? await analyzeWithAnthropic(input.image, prompt, input.settings)
            : provider === "ollama"
              ? await analyzeWithOllama(input.image, prompt, input.settings)
              : await analyzeWithOpenAI(input.image, prompt, input.settings);
      return { analysis, provider };
    } catch (error) {
      lastError =
        error instanceof Error ? error : new Error("Analisis vision gagal.");
      logAiEvent("api_error", {
        provider,
        message: lastError.message,
      });
    }
  }

  throw lastError ?? new Error("Analisis vision gagal.");
}

function getVisionCandidates(settings: VisionSettings): VisionCapableProvider[] {
  if (
    settings.provider === "huggingface" ||
    settings.provider === "groq" ||
    settings.provider === "openrouter"
  ) {
    return [];
  }

  const available: VisionCapableProvider[] = [
    ...(settings.openaiApiKey ? ["openai" as const] : []),
    ...(settings.geminiApiKey ? ["gemini" as const] : []),
    ...(settings.anthropicApiKey ? ["anthropic" as const] : []),
    ...(settings.ollamaEnabled ? ["ollama" as const] : []),
  ];

  if (settings.provider === "auto") return available;

  const preferred = settings.provider as VisionCapableProvider;
  const preferredAvailable =
    preferred === "ollama"
      ? true
      : available.includes(preferred);

  if (!preferredAvailable) {
    return available;
  }

  return [preferred, ...available.filter((p) => p !== preferred)];
}
