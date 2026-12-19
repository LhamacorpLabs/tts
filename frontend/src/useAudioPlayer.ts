import { useCallback, useEffect, useRef, useState } from "react";
import { fetchAudioUrl } from "./api";

// One shared <audio> element: starting a clip stops the previous one. Clips are fetched with the login token
// (an <audio src> cannot send headers) and cached as blob URLs until the page unmounts.
export function useAudioPlayer() {
  const audio = useRef<HTMLAudioElement | null>(null);
  const urls = useRef(new Map<string, string>());
  const current = useRef<string | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const [error, setError] = useState("");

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
        audio.current.onended = () => { current.current = null; setPlaying(null); };
      }
      const a = audio.current;
      if (current.current === id) { a.pause(); current.current = null; setPlaying(null); return; }
      let url = urls.current.get(id);
      if (!url) { url = await fetchAudioUrl(path); urls.current.set(id, url); }
      a.src = url;
      current.current = id; setPlaying(id);
      await a.play();
    } catch (e) { current.current = null; setPlaying(null); setError((e as Error).message); }
  }, []);

  return { playing, error, toggle };
}
