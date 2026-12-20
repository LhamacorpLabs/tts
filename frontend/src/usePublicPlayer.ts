import { useCallback, useEffect, useRef, useState } from "react";

// The listener's player. Same shape as useAudioPlayer (so <Wave> can drive it), but the clip is a plain URL:
// the share link needs no login token, so <audio src> can load it directly.
export function usePublicPlayer(url: string | null) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!url) return;
    const a = new Audio(url);
    a.onended = () => setPlaying(null);
    a.onpause = () => setPlaying(null);
    a.onplay = () => setPlaying("clip");
    a.onerror = () => setError("This recording could not be loaded.");
    audio.current = a;
    return () => { a.pause(); a.onended = a.onpause = a.onplay = a.onerror = null; audio.current = null; setPlaying(null); };
  }, [url]);

  const toggle = useCallback(async () => {
    const a = audio.current;
    if (!a) return;
    setError("");
    try { if (a.paused) await a.play(); else a.pause(); } catch (e) { setError((e as Error).message); }
  }, []);
  const progress = useCallback(() => { const a = audio.current; return a && a.duration > 0 ? Math.min(1, a.currentTime / a.duration) : 0; }, []);
  const seek = useCallback(async (_id: string, _path: string, fraction: number) => {
    const a = audio.current;
    if (!a) return;
    if (a.duration > 0) a.currentTime = Math.min(1, Math.max(0, fraction)) * a.duration;
    if (a.paused) await toggle();
  }, [toggle]);

  return { playing, error, toggle, progress, seek };
}
