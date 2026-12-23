import { useEffect, useRef, useState } from "react";
import { seekSlider } from "../a11y";
import { Icon } from "../ui";

const BARS = 48;
const FLAT = Array<number>(BARS).fill(0.2);

// The loudest sample in each slice of the clip, scaled so the loudest bar is full height.
async function readWave(file: File) {
  const ctx = new AudioContext();
  try {
    const audio = await ctx.decodeAudioData(await file.arrayBuffer());
    const data = audio.getChannelData(0);
    const size = Math.max(1, Math.floor(data.length / BARS));
    const peaks = FLAT.map((_, i) => data.subarray(i * size, (i + 1) * size).reduce((top, s) => Math.max(top, Math.abs(s)), 0));
    const top = Math.max(...peaks) || 1;
    return { peaks: peaks.map((p) => p / top), seconds: audio.duration };
  } finally { void ctx.close(); }
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** The chosen recording: play it, seek in it, or swap it for another. */
export default function ClipPreview({ file, onReplace }: { file: File; onReplace: () => void }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [url, setUrl] = useState("");
  const [wave, setWave] = useState({ peaks: FLAT, seconds: 0 });
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    setWave({ peaks: FLAT, seconds: 0 }); setPlaying(false); setProgress(0);
    let current = true;
    // A clip the browser cannot decode keeps the flat bars; it can still be uploaded.
    readWave(file).then((w) => { if (current) setWave(w); }).catch(() => {});
    const next = typeof URL.createObjectURL === "function" ? URL.createObjectURL(file) : "";
    setUrl(next);
    return () => { current = false; if (next) URL.revokeObjectURL(next); };
  }, [file]);

  // Recordings made in a browser can report no length, so the decoded one comes first.
  const length = () => wave.seconds || (Number.isFinite(audio.current?.duration) ? audio.current!.duration : 0);
  const toggle = () => {
    const a = audio.current;
    if (!a) return;
    if (playing) a.pause(); else void a.play()?.catch(() => setPlaying(false));
  };
  const seek = (fraction: number) => {
    if (!audio.current || !length()) return;
    audio.current.currentTime = fraction * length();
    setProgress(fraction);
  };

  return (
    <div className="clip">
      <audio ref={audio} src={url || undefined} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
        onEnded={() => setProgress(0)} onTimeUpdate={(e) => { if (length()) setProgress(e.currentTarget.currentTime / length()); }} />
      <button type="button" className="clip-play" data-clip-play aria-label={playing ? "Pause recording" : "Play recording"} onClick={toggle}>
        <Icon name={playing ? "pause" : "play"} size={15} />
      </button>
      <div className="clip-main">
        <div className="clip-meta"><span className="ellip">{file.name}</span>{!!wave.seconds && <span className="muted">{clock(wave.seconds)}</span>}</div>
        <div className="clip-wave" {...seekSlider("Position in the recording", progress, seek, toggle)}
          onClick={(e) => { const box = e.currentTarget.getBoundingClientRect(); if (box.width) seek((e.clientX - box.left) / box.width); }}>
          {wave.peaks.map((p, i) => <i key={i} className={i < progress * BARS ? "played" : ""} style={{ height: `${Math.max(12, p * 100)}%` }} />)}
        </div>
      </div>
      <button type="button" className="btn small quiet" onClick={onReplace}>Replace</button>
    </div>
  );
}
