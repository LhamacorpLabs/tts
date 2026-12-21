import { useEffect, useRef, useState } from "react";

// The effects panel's own player. `src` can change while it plays (original to edited, or a fresh rendering);
// playback carries on from the same point in the new audio.
export function useCompare(src: string | null, fallbackSeconds: number) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const at = useRef(0);   // how far through, 0..1, kept across a change of source
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [seconds, setSeconds] = useState(fallbackSeconds);
  const wanted = useRef(false);   // asked to play before the audio had arrived

  function element() {
    if (!audio.current) {
      const a = new Audio();
      a.ontimeupdate = () => { if (a.duration > 0) { at.current = a.currentTime / a.duration; setProgress(at.current); } };
      a.onloadedmetadata = () => { if (a.duration > 0 && Number.isFinite(a.duration)) { setSeconds(a.duration); a.currentTime = at.current * a.duration; } };
      a.onended = () => { at.current = 0; setProgress(0); setPlaying(false); wanted.current = false; };
      audio.current = a;
    }
    return audio.current;
  }
  const start = () => { setPlaying(true); Promise.resolve(element().play()).catch(() => { setPlaying(false); wanted.current = false; }); };

  useEffect(() => {
    if (!src) return;
    const a = element();
    a.src = src;
    if (wanted.current) start();
  }, [src]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { audio.current?.pause(); }, []);

  function toggle() {
    if (wanted.current) { wanted.current = false; audio.current?.pause(); setPlaying(false); return; }
    wanted.current = true;
    if (src) start(); else setPlaying(true);
  }
  function seek(fraction: number) {
    at.current = Math.min(1, Math.max(0, fraction));
    setProgress(at.current);
    const a = audio.current;
    if (a && a.duration > 0) a.currentTime = at.current * a.duration;
  }
  return { playing, progress, seconds, toggle, seek };
}
