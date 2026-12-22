import { CSSProperties, ReactNode, useEffect, useState } from "react";
import { seekSlider } from "./a11y";
import type { useAudioPlayer } from "./useAudioPlayer";

type Player = ReturnType<typeof useAudioPlayer>;

// Playhead position of clip `id`, 0..1. Only the clip that is playing re-renders as it moves.
function usePlayhead(player: Player | undefined, id: string | undefined): number {
  const [value, setValue] = useState(0);
  const playing = !!player && player.playing === id;
  useEffect(() => {
    if (!player || !id) return;
    setValue(player.progress(id));
    if (!playing) return;
    let frame = requestAnimationFrame(function tick() { setValue(player.progress(id)); frame = requestAnimationFrame(tick); });
    return () => cancelAnimationFrame(frame);
  }, [player, id, playing]);
  return value;
}

// A stable colour per name, so a voice looks the same everywhere.
export function voiceGradient(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `linear-gradient(135deg, hsl(${h} 80% 68%), hsl(${(h + 60) % 360} 70% 52%))`;
}

// Colours that tell the speakers of one conversation apart (--spk-1 to --spk-8 in styles.css). They go by who speaks
// first, not by name: colours taken from names can come out nearly the same. Keys are "preset:ryan" or "clone:<id>".
export function speakerPalette(keys: string[]): Map<string, string> {
  return new Map([...new Set(keys)].map((key, i) => [key, `var(--spk-${(i % 8) + 1})`]));
}

// A colour for each of `count` waveform bars: the voice speaking at that point of the clip, or none during a pause.
export function speakerColors(lines: { kind: string; voice: string; span?: [number, number] }[], count: number): (string | undefined)[] {
  const palette = speakerPalette(lines.map((l) => `${l.kind}:${l.voice}`));
  return Array.from({ length: count }, (_, i) => {
    const at = (i + 0.5) / count;
    const line = lines.find((l) => l.span && at >= l.span[0] && at < l.span[1]);
    return line && palette.get(`${line.kind}:${line.voice}`);
  });
}

/** A voice's picture when it has one, otherwise its gradient. */
export function Avatar({ name, size = 20, square = false, src }: { name: string; size?: number; square?: boolean; src?: string | null }) {
  const style = { width: size, height: size, ...(square ? { borderRadius: size * 0.3 } : {}) };
  return src
    ? <img className="avatar" src={src} alt="" style={{ ...style, objectFit: "cover" }} />
    : <span className="avatar" style={{ ...style, background: voiceGradient(name) }} aria-hidden="true" />;
}

export interface Speaker { name: string; src?: string | null }

// The voices of a conversation, each once, in the order they first speak. `imageFor` finds a cloned voice's picture.
export function speakersOf(lines: { kind: string; voice: string; label: string }[], imageFor?: (id: string) => string | null): Speaker[] {
  const byVoice = new Map(lines.map((l) => [`${l.kind}:${l.voice}`, { name: l.label, src: l.kind === "clone" ? imageFor?.(l.voice) : null }]));
  return [...byVoice.values()];
}

/** Several avatars overlapping, the first speaker on top. Past `max`, the rest are counted in a last circle. */
export function AvatarStack({ speakers, size = 20, max = 3 }: { speakers: Speaker[]; size?: number; max?: number }) {
  const shown = speakers.length > max ? speakers.slice(0, max - 1) : speakers;
  const rest = speakers.length - shown.length;
  return (
    <span className="avatar-stack" role="img" aria-label={speakers.map((s) => s.name).join(", ")}
      style={{ "--overlap": `${Math.round(size * 0.35)}px` } as CSSProperties}>
      {shown.map((s, i) => <span key={i} style={{ zIndex: max - i }}><Avatar name={s.name} size={size} src={s.src} /></span>)}
      {rest > 0 && <span className="avatar more" style={{ width: size, height: size, fontSize: Math.max(9, size * 0.38) }}>+{rest}</span>}
    </span>
  );
}

export function fmtDuration(seconds: number | null): string {
  if (seconds == null) return "";
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// Shrink the server's peaks (0..100) to `count` bars, keeping the loudest value in each group.
export function resamplePeaks(peaks: number[], count: number): number[] {
  return Array.from({ length: count }, (_, i) => {
    const from = Math.floor((i * peaks.length) / count);
    const to = Math.max(from + 1, Math.floor(((i + 1) * peaks.length) / count));
    return Math.max(...peaks.slice(from, to)) / 100;
  });
}

// The bars of a clip that have been played so far.
export function playedBars(count: number, progress: number): number {
  return Math.min(count, Math.max(0, Math.floor(progress * count + 1e-9)));
}

// Bar heights for a clip: its real peaks when the server sent them, otherwise decorative bars derived from `seed`.
export function waveHeights(seed: string, peaks: number[] | null | undefined, count: number, amp: number): number[] {
  let h = 7;
  for (const ch of seed) h = (h * 33 + ch.charCodeAt(0)) >>> 0;
  return peaks && peaks.length > 0
    ? resamplePeaks(peaks, count).map((p) => 4 + Math.round(p * amp * 2))
    : Array.from({ length: count }, (_, i) => 4 + Math.round(Math.abs(Math.sin(i * 0.8 + (h % 9)) + Math.sin(i * 0.31 + (h % 5))) * amp));
}

// With `play`, the bars fill as the clip plays and a click on the waveform jumps to that point.
export function Wave({ seed, peaks, count = 18, amp = 7.5, big = false, play, colors }:
  { seed: string; peaks?: number[] | null; count?: number; amp?: number; big?: boolean; play?: { player: Player; id: string; path: string }; colors?: (string | undefined)[] }) {
  const real = !!peaks && peaks.length > 0;
  const bars = waveHeights(seed, peaks, count, amp);
  const playhead = usePlayhead(play?.player, play?.id);
  const [sought, setSought] = useState<number | null>(null);   // where the keys last jumped to, while the audio catches up
  useEffect(() => { setSought(null); }, [playhead]);
  const at = sought ?? playhead;
  const played = playedBars(count, at);
  const seek = play && ((e: React.MouseEvent<HTMLSpanElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    if (box.width > 0) void play.player.seek(play.id, play.path, (e.clientX - box.left) / box.width);
  });
  return (
    <span className={`wave${big ? " big" : ""}${real ? " real" : ""}${seek ? " seek" : ""}`} onClick={seek}
      {...(play ? seekSlider("Playback position", at, (to) => { setSought(to); void play.player.seek(play.id, play.path, to); }, () => void play.player.toggle(play.id, play.path)) : { "aria-hidden": true })}>
      {bars.map((b, i) => <i key={i} className={i < played ? "played" : undefined}
        style={{ height: b, ...(colors?.[i] ? { background: colors[i], opacity: i < played ? 1 : 0.55 } : {}) }} />)}
    </span>
  );
}

export function Mark({ size = 32 }: { size?: number }) {
  return <span className="mark" style={{ width: size, height: size }} aria-hidden="true"><i /><i /><i /><i /><i /></span>;
}

type IconName = "retry" | "chevron" | "mic" | "users" | "play" | "pause" | "download" | "trash" | "edit" | "clock" | "x" | "upload" | "sliders" | "globe" | "spark" | "lock" | "mail" | "server" | "plus" | "link" | "chart" | "copy" | "check" | "star" | "more" | "user" | "logout" | "info" | "wand" | "expand" | "minimize";
const PATHS: Record<IconName, ReactNode> = {
  plus: <path d="M12 5v14M5 12h14" />,
  expand: <path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7" />,
  minimize: <path d="M20 10h-6V4M14 10l6-6M4 14h6v6M10 14l-6 6" />,
  copy: <><rect x="9" y="9" width="11" height="11" rx="2.5" /><path d="M5 15V6.5A2.5 2.5 0 0 1 7.5 4H15" /></>,
  check: <path d="M5 12.5l4.5 4.5L19 7" />,
  star: <path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 17l-5.2 2.7 1-5.9L3.5 9.7l5.9-.8z" />,
  link: <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />,
  chart: <path d="M4 20V4M4 20h16M8 16v-4M12 16V8M16 16v-6" />,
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
  lock: <><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>,
  mail: <><rect x="3" y="5" width="18" height="14" rx="2.5" /><path d="m4 7.5 8 6 8-6" /></>,
  sliders: <path d="M4 7h10M18 7h2M4 17h2M10 17h10M14 4v6M6 14v6" />,
  more: <><circle cx="5" cy="12" r="1.4" fill="currentColor" /><circle cx="12" cy="12" r="1.4" fill="currentColor" /><circle cx="19" cy="12" r="1.4" fill="currentColor" /></>,
  user: <><circle cx="12" cy="8" r="3.5" /><path d="M5 20c0-3.6 3.1-6 7-6s7 2.4 7 6" /></>,
  logout: <path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M10 8l-4 4 4 4M6 12h10" />,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 7.8v.01" /></>,
  wand: <path d="M5 19 16 8M14 5l1-2 1 2 2 1-2 1-1 2-1-2-2-1zM18 13l.7-1.4L20 11l-1.3-.6L18 9l-.7 1.4L16 11l1.3.6z" />,
  server: <><rect x="3" y="4" width="18" height="6.5" rx="2" /><rect x="3" y="13.5" width="18" height="6.5" rx="2" /><path d="M7 7.25h.01M7 16.75h.01" /></>,
};

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{PATHS[name]}</svg>
  );
}
