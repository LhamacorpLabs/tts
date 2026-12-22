import { useCallback, useEffect, useRef, useState } from "react";
import { fetchAudioUrl } from "./api";

// One shared <audio> element: starting a clip stops the previous one. Clips are fetched with the login token
// (an <audio src> cannot send headers) and cached as blob URLs until the page unmounts.
export function useAudioPlayer() {
  const audio = useRef<HTMLAudioElement | null>(null);
  const urls = useRef(new Map<string, string>());
  const current = useRef<string | null>(null);
  const loaded = useRef<string | null>(null); // the clip in the audio element, playing or paused
  const [playing, setPlaying] = useState<string | null>(null);
  const [error, setError] = useState("");
  const starting = useRef<{ id: string; done: Promise<void> } | null>(null);

  useEffect(() => () => {
    audio.current?.pause();
    urls.current.forEach((u) => URL.revokeObjectURL(u));
    urls.current.clear();
  }, []);

  const toggle = useCallback(async (id: string, path: string) => {
    setError("");
    try {
      if (!audio.current) {
        audio.current = new Audio();
        audio.current.onended = () => { current.current = null; loaded.current = null; setPlaying(null); };
      }
      const a = audio.current;
      if (current.current === id) { a.pause(); current.current = null; setPlaying(null); return; }
      let url = urls.current.get(id);
      if (!url) { url = await fetchAudioUrl(path); urls.current.set(id, url); }
      if (loaded.current !== id) a.src = url; // resuming a paused clip keeps its position
      loaded.current = id;
      current.current = id; setPlaying(id);
      await a.play();
    } catch (e) { current.current = null; setPlaying(null); setError((e as Error).message); }
  }, []);

  // How far through clip `id` the player is, 0..1. Zero unless it is the clip in the audio element.
  const progress = useCallback((id: string) => {
    const a = audio.current;
    return a && loaded.current === id && a.duration > 0 ? Math.min(1, a.currentTime / a.duration) : 0;
  }, []);

  // Jump to a point in a clip, starting it if it is not the one playing.
  const seek = useCallback(async (id: string, path: string, fraction: number) => {
    if (current.current !== id) {
      // Keys repeat while the clip is still being fetched; a second toggle would pause it again.
      if (starting.current?.id !== id) starting.current = { id, done: toggle(id, path).finally(() => { starting.current = null; }) };
      await starting.current.done;
    }
    const a = audio.current;
    if (a && loaded.current === id && a.duration > 0) a.currentTime = Math.min(1, Math.max(0, fraction)) * a.duration;
  }, [toggle]);

  return { playing, error, toggle, progress, seek };
}
