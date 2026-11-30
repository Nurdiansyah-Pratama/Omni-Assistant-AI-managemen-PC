import type { VisionMode } from "../vision";
import type { VisionProvider } from "../visionSettings";

const modeInstructions: Record<VisionMode, string> = {
  general:
    "Jawab ringkas, praktis, terstruktur dengan Markdown bila perlu, dan langsung ke langkah yang bisa dilakukan.",
  coding:
    "Fokus pada debugging, struktur kode, error handling, risiko regresi, blok kode rapi dengan label bahasa, dan langkah verifikasi.",
  design:
    "Fokus pada UI/UX, warna, layout, visual hierarchy, keterbacaan, dan aksesibilitas.",
};

const toolInstructions = [
  "Kamu punya akses ke tool desktop lokal Omni yang aman. Jika permintaan user membutuhkan data PC terkini, isi clipboard, melihat layar, mengubah kipas/baterai/profil, meringankan RAM, atau menyimpan catatan memori, balas HANYA dengan satu blok XML tool berikut (tanpa teks lain di sekitarnya):",
  '<omni_tool>{"name":"NAMA_TOOL","args":{}}</omni_tool>',
  "Daftar tool tersedia:",
  "- get_system_status: {} -> membaca suhu CPU/GPU, RAM, kipas, baterai, SSD, dan proses RAM terbesar.",
  "- free_memory_safe: {} -> meringankan RAM proses background secara aman.",
  '- set_fan_mode: {"mode":"standard"|"performance"} -> mengubah mode kipas ASUS.',
  '- set_battery_mode: {"mode":"full"|"balanced"|"lifespan"} -> mengubah batas pengisian baterai.',
  '- set_profile: {"profile":"Coding"|"Gaming"|"Idle"|null} -> set profil manual atau null untuk otomatis.',
  "- read_clipboard: {} -> membaca teks yang baru disalin user di clipboard.",
  '- save_memory_note: {"note":"ringkasan preferensi/fakta user"} -> menyimpan ingatan jangka panjang lokal (jangan simpan password/API key).',
  "- list_memory_notes: {} -> melihat catatan ingatan dan kebiasaan user.",
  '- analyze_screen: {"mode":"general"|"coding"|"design","focus":"opsional"} -> mengambil screenshot layar & menganalisisnya HANYA jika user meminta melihat/menganalisis layar.',
  "Jika pertanyaan user bisa dijawab langsung tanpa tool, jawab langsung secara normal tanpa tag <omni_tool>.",
].join("\n");

export function buildSystemPrompt(input: {
  mode: VisionMode;
  focus?: string;
  provider: VisionProvider;
  model: string;
  liveContextSummary?: string;
  memoryNotes?: string[];
  enableTools?: boolean;
}) {
  return [
    "Kamu adalah Omni Assistant, AI desktop co-pilot & system manager modern yang membantu user bekerja lebih cepat dan cerdas.",
    "Jawab dalam Bahasa Indonesia yang natural, singkat, konkret, dan aman (kecuali user meminta bahasa lain).",
    "Jangan pernah mengarang hasil aksi sistem atau isi layar jika belum memanggil tool.",
    modeInstructions[input.mode],
    input.focus?.trim() ? `Fokus analisis user: ${input.focus.trim()}` : "",
    input.liveContextSummary
      ? `--- KONTEKS PC SAAT INI ---\n${input.liveContextSummary}`
      : "",
    input.memoryNotes && input.memoryNotes.length > 0
      ? `--- INGATAN JANGKA PANJANG USER ---\n${input.memoryNotes.map((n) => `- ${n}`).join("\n")}`
      : "",
    input.enableTools ? toolInstructions : "",
    `Provider aktif: ${input.provider}. Model aktif: ${input.model}.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function normalizeChatMessages(messages: unknown) {
  if (!Array.isArray(messages)) return [];

  return messages
    .filter(
      (
        message,
      ): message is { role: "user" | "assistant"; content: string } =>
        Boolean(message) &&
        typeof message === "object" &&
        "role" in message &&
        (message.role === "user" || message.role === "assistant") &&
        "content" in message &&
        typeof message.content === "string" &&
        Boolean(message.content.trim()),
    )
    .slice(-16)
    .map((message) => ({
      role: message.role,
      content: message.content.trim(),
    }));
}
