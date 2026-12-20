import { useEffect, useState } from "react";
import { fetchAudioBytes } from "./api";

// Collapse samples into `count` peak values, each 0..1 and normalised so the loudest bar is 1.
export function computePeaks(samples: Float32Array, count: number): number[] {
  const size = Math.max(1, Math.floor(samples.length / count));
  const peaks = Array.from({ length: count }, (_, i) => {
    let max = 0;
    const end = Math.min(samples.length, (i + 1) * size);
    for (let j = i * size; j < end; j++) { const v = Math.abs(samples[j]); if (v > max) max = v; }
    return max;
  });
  const top = Math.max(...peaks);
  return top > 0 ? peaks.map((p) => p / top) : peaks;
}

const cache = new Map<string, number[]>();
const pending = new Map<string, Promise<number[] | null>>();
const MAX_CONCURRENT = 2;
let active = 0;
const queue: (() => void)[] = [];
const acquire = () => new Promise<void>((res) => { if (active < MAX_CONCURRENT) { active++; res(); } else queue.push(() => { active++; res(); }); });
const release = () => { active--; queue.shift()?.(); };

async function decode(path: string, count: number): Promise<number[] | null> {
  const Ctx = typeof window !== "undefined" ? window.AudioContext : undefined;
  if (!Ctx) return null;
  await acquire();
  try {
    const bytes = await fetchAudioBytes(path);
    const ctx = new Ctx();
    try {
      const buf = await ctx.decodeAudioData(bytes);
      return computePeaks(buf.getChannelData(0), count);
    } finally { void ctx.close(); }
  } catch { return null; }
  finally { release(); }
}

// Real peaks for an audio clip, or undefined while loading / if it cannot be decoded. Cached per clip.
export function useWaveform(path: string | undefined, count: number): number[] | undefined {
  const key = path ? `${path}#${count}` : "";
  const [peaks, setPeaks] = useState<number[] | undefined>(key ? cache.get(key) : undefined);
  useEffect(() => {
    if (!path) { setPeaks(undefined); return; }
    const hit = cache.get(key);
    if (hit) { setPeaks(hit); return; }
    let live = true;
    let p = pending.get(key);
    if (!p) { p = decode(path, count); pending.set(key, p); }
    p.then((r) => { pending.delete(key); if (r) cache.set(key, r); if (live && r) setPeaks(r); });
    return () => { live = false; };
  }, [path, count, key]);
  return peaks;
}
