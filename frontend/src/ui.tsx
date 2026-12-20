import { ReactNode, useEffect, useRef, useState } from "react";
import { useWaveform } from "./useWaveform";

// True once the element has scrolled into view (and stays true), so off-screen clips are never decoded.
function useVisible<T extends Element>() {
  const ref = useRef<T>(null);
  const [visible, setVisible] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const el = ref.current;
    if (visible || !el) return;
    const io = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) { setVisible(true); io.disconnect(); } });
    io.observe(el);
    return () => io.disconnect();
  }, [visible]);
  return [ref, visible] as const;
}

// A stable colour per name, so a voice looks the same everywhere.
export function voiceGradient(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `linear-gradient(135deg, hsl(${h} 80% 68%), hsl(${(h + 60) % 360} 70% 52%))`;
}

export function Avatar({ name, size = 20, square = false }: { name: string; size?: number; square?: boolean }) {
  return <span className="avatar" style={{ width: size, height: size, background: voiceGradient(name), ...(square ? { borderRadius: size * 0.3 } : {}) }} aria-hidden="true" />;
}

export function fmtDuration(seconds: number | null): string {
  if (seconds == null) return "";
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// A waveform of the real audio. Until the clip has been decoded (or if it cannot be), it shows
// decorative placeholder bars derived from `seed`.
export function Wave({ seed, src, count = 18, amp = 7.5, big = false }: { seed: string; src?: string; count?: number; amp?: number; big?: boolean }) {
  const [ref, visible] = useVisible<HTMLSpanElement>();
  const peaks = useWaveform(visible ? src : undefined, count);
  let h = 7;
  for (const ch of seed) h = (h * 33 + ch.charCodeAt(0)) >>> 0;
  const bars = peaks
    ? peaks.map((p) => 4 + Math.round(p * amp * 2))
    : Array.from({ length: count }, (_, i) => 4 + Math.round(Math.abs(Math.sin(i * 0.8 + (h % 9)) + Math.sin(i * 0.31 + (h % 5))) * amp));
  return <span ref={ref} className={`wave${big ? " big" : ""}${peaks ? " real" : ""}`} aria-hidden="true">{bars.map((b, i) => <i key={i} style={{ height: b }} />)}</span>;
}

export function Mark({ size = 32 }: { size?: number }) {
  return <span className="mark" style={{ width: size, height: size }} aria-hidden="true"><i /><i /><i /><i /><i /></span>;
}

type IconName = "retry" | "chevron" | "mic" | "users" | "play" | "pause" | "download" | "trash" | "edit" | "clock" | "x" | "upload" | "sliders" | "globe" | "spark";
const PATHS: Record<IconName, ReactNode> = {
  chevron: <path d="M6 9l6 6 6-6" />,
  retry: <path d="M4 12a8 8 0 0 1 14-5.3M20 4v4h-4M20 12a8 8 0 0 1-14 5.3M4 20v-4h4" />,
  mic: <><path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z" /><path d="M19 11a7 7 0 0 1-14 0M12 18v3" /></>,
  users: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18.5 14.5A6 6 0 0 1 21.5 20" /></>,
  play: <path d="M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5z" fill="currentColor" stroke="none" />,
  pause: <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor" stroke="none" />,
  download: <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />,
  trash: <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />,
  edit: <path d="M4 20h4L19 9l-4-4L4 16v4zM13 7l4 4" />,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  x: <path d="M6 6l12 12M18 6L6 18" />,
  upload: <path d="M12 16V4M7 9l5-5 5 5M5 20h14" />,
  globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></>,
  spark: <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />,
  sliders: <path d="M4 7h10M18 7h2M4 17h2M10 17h10M14 4v6M6 14v6" />,
};

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{PATHS[name]}</svg>
  );
}
