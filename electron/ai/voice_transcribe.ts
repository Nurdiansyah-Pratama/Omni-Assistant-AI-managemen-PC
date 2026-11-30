import { getVisionSettings } from "../visionSettings";
import { logAiEvent } from "./ai_logger";

export interface VoiceTranscribeInput {
  audioBase64: string;
  mimeType?: string;
}

export interface VoiceTranscribeResult {
  ok: boolean;
  text?: string;
  provider?: "gemini" | "openai";
  error?: string;
}

async function transcribeWithGemini(
  audioBase64: string,
  mimeType: string,
  apiKey: string,
  model: string,
): Promise<string> {
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [
              {
                inline_data: {
                  mime_type: mimeType,
                  data: audioBase64,
                },
              },
              {
                text: "Transkripsikan ucapan pada audio ini secara akurat sesuai bahasa aslinya (Bahasa Indonesia atau Inggris). Balas HANYA dengan teks hasil transkripsi tanpa tanda kutip atau komentar tambahan. Jika tidak ada suara yang jelas, balas kosong.",
              },
            ],
          },
        ],
        generationConfig: {
          temperature: 0,
          maxOutputTokens: 512,
        },
      }),
    },
  );

  const payload = (await response.json().catch(() => undefined)) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string; thought?: boolean }> };
    }>;
    error?: { message?: string };
  };

  if (!response.ok) {
    throw new Error(
      payload?.error?.message ?? `Gemini audio gagal (${response.status}).`,
    );
  }

  return (
    payload?.candidates?.[0]?.content?.parts
      ?.filter((part) => !part.thought)
      .map((part) => part.text ?? "")
      .join("")
      .trim() ?? ""
  );
}

async function transcribeWithOpenAI(
  audioBase64: string,
  mimeType: string,
  apiKey: string,
): Promise<string> {
  const buffer = Buffer.from(audioBase64, "base64");
  const ext = mimeType.includes("ogg")
    ? "ogg"
    : mimeType.includes("mp4") || mimeType.includes("m4a")
      ? "m4a"
      : "webm";

  const form = new FormData();
  const blob = new Blob([buffer], { type: mimeType });
  form.append("file", blob, `voice.${ext}`);
  form.append("model", "whisper-1");

  const response = await fetch(
    "https://api.openai.com/v1/audio/transcriptions",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      body: form,
    },
  );

  const payload = (await response.json().catch(() => undefined)) as {
    text?: string;
    error?: { message?: string };
  };

  if (!response.ok) {
    throw new Error(
      payload?.error?.message ?? `OpenAI audio gagal (${response.status}).`,
    );
  }

  return payload?.text?.trim() ?? "";
}

export async function transcribeVoiceAudio(
  input: VoiceTranscribeInput,
): Promise<VoiceTranscribeResult> {
  const settings = getVisionSettings();
  const mimeType = input.mimeType?.split(";")[0]?.trim() || "audio/webm";
  const cleanBase64 = input.audioBase64.includes(",")
    ? input.audioBase64.split(",")[1]
    : input.audioBase64;

  if (!cleanBase64) {
    return { ok: false, error: "Rekaman suara kosong." };
  }

  const order: Array<"gemini" | "openai"> =
    settings.provider === "openai"
      ? ["openai", "gemini"]
      : ["gemini", "openai"];

  let lastError = "";
  for (const provider of order) {
    try {
      if (provider === "gemini" && settings.geminiApiKey) {
        logAiEvent("voice_transcribe", { provider: "gemini" });
        const text = await transcribeWithGemini(
          cleanBase64,
          mimeType,
          settings.geminiApiKey,
          settings.geminiModel,
        );
        return { ok: true, text, provider: "gemini" };
      }
      if (provider === "openai" && settings.openaiApiKey) {
        logAiEvent("voice_transcribe", { provider: "openai" });
        const text = await transcribeWithOpenAI(
          cleanBase64,
          mimeType,
          settings.openaiApiKey,
        );
        return { ok: true, text, provider: "openai" };
      }
    } catch (error) {
      lastError =
        error instanceof Error ? error.message : "Transkripsi suara gagal.";
      logAiEvent("api_error", { provider, message: lastError });
    }
  }

  return {
    ok: false,
    error:
      lastError ||
      "Input suara membutuhkan API key Gemini atau OpenAI. Atur di menu AI.",
  };
}
