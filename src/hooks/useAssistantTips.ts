import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { VisionMode } from "../types/vision";

const passiveTips = [
  "Tekan Ctrl+Shift+Space kapan saja untuk membuka Omni.",
  "Ketik /rawat untuk cek kesehatan baterai, SSD & jadwal bersihkan kipas.",
  "Ketik /tips untuk rekomendasi thermal paste (PTM7950/MX-6) & perawatan laptop.",
  "Klik saya untuk chat lewat API Key atau Ollama AI offline.",
];

export function useAssistantTips() {
  const [message, setMessage] = useState(passiveTips[0]);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const tipIndexRef = useRef(0);
  const isAnalyzingRef = useRef(false);
  const notificationUntilRef = useRef(0);

  useEffect(() => {
    const interval = window.setInterval(() => {
      if (Date.now() < notificationUntilRef.current) return;

      const next = (tipIndexRef.current + 1) % passiveTips.length;
      tipIndexRef.current = next;
      setMessage(passiveTips[next]);
    }, 9000);

    return () => window.clearInterval(interval);
  }, []);

  const showNotification = useCallback(
    (content: string, durationMilliseconds = 45_000) => {
      notificationUntilRef.current = Date.now() + durationMilliseconds;
      setMessage(
        content.length > 190 ? `${content.slice(0, 187)}...` : content,
      );
    },
    [],
  );

  const analyzeScreen = useCallback(
    async (mode: VisionMode = "general", userPrompt?: string) => {
      if (!window.assistant?.analyzeScreen || isAnalyzingRef.current) return;

      isAnalyzingRef.current = true;
      setIsAnalyzing(true);
      setMessage("Sedang mengambil snapshot layar...");

      try {
        const result = await window.assistant.analyzeScreen({
          mode,
          userPrompt,
        });
        const compactMessage =
          result.analysis.length > 180
            ? `${result.analysis.slice(0, 177)}...`
            : result.analysis;

        setMessage(compactMessage);
        return result;
      } catch {
        const errorMessage =
          "Analisis gagal. Buka chat dan periksa provider serta API key.";
        setMessage(errorMessage);
        throw new Error(errorMessage);
      } finally {
        isAnalyzingRef.current = false;
        setIsAnalyzing(false);
      }
    },
    [],
  );

  return useMemo(
    () => ({
      message,
      isAnalyzing,
      analyzeScreen,
      showNotification,
    }),
    [message, isAnalyzing, analyzeScreen, showNotification],
  );
}
