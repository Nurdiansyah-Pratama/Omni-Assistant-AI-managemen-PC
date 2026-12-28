import { useCallback, useEffect, useState } from "react";
import {
  defaultMediaDanceState,
  type MediaDanceState,
} from "../types/mediaDance";

export function useMusicDance() {
  const [mediaDance, setMediaDance] = useState<MediaDanceState>(
    defaultMediaDanceState,
  );

  useEffect(() => {
    let active = true;
    if (window.assistant?.getMediaDanceState) {
      void window.assistant
        .getMediaDanceState()
        .then((initial) => {
          if (active && initial) {
            setMediaDance(initial);
          }
        })
        .catch(() => {});
    }

    const unsubscribe = window.assistant?.onMediaDanceChanged?.((next) => {
      if (active && next) {
        setMediaDance(next);
      }
    });

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  const setDanceEnabled = useCallback((enabled: boolean) => {
    setMediaDance((prev) => ({
      ...prev,
      enabled,
      dancing: enabled ? prev.dancing : false,
    }));
    if (window.assistant?.setMusicDanceEnabled) {
      void window.assistant
        .setMusicDanceEnabled(enabled)
        .then((updated) => {
          if (updated) setMediaDance(updated);
        })
        .catch(() => {});
    }
  }, []);

  return {
    mediaDance,
    setDanceEnabled,
  };
}
