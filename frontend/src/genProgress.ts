import { useEffect, useRef, useState } from "react";

// The server only reports a chunk once it is finished, and the page only hears about it on its poll. So the
// progress shown is an estimate: the finished chunks are exact, and inside the current chunk it eases toward the
// next checkpoint at the pace of the chunks seen so far, never reaching it before the server says so.
const GUESS_MS = 5000;     // per chunk, before this page has seen one finish
const CAP = 0.92;          // how much of the current chunk the estimate may claim

export type Seen = { t0: number; tObs: number; done0: number; done: number; max: number };

export function newSeen(done: number, now: number): Seen {
  return { t0: now, tObs: now, done0: done, done, max: 0 };
}

export function observe(seen: Seen, done: number, now: number): void {
  if (done !== seen.done) { seen.done = done; seen.tObs = now; }
}

// 0..100, or null while there is nothing honest to show (the job has not been split yet, or it is one chunk).
export function estimate(seen: Seen, total: number, now: number): number | null {
  if (total <= 0) return null;
  if (seen.done >= total) return 100;
  if (total === 1) return null;
  const landed = seen.done - seen.done0;
  const perChunk = landed > 0 ? Math.max(500, (seen.tObs - seen.t0) / landed) : GUESS_MS;
  const inside = CAP * (1 - Math.exp(-Math.max(0, now - seen.tObs) / perChunk));
  seen.max = Math.max(seen.max, ((seen.done + inside) / total) * 100);
  return seen.max;
}

export function useEstimate(done: number, total: number): number | null {
  const seen = useRef<Seen | null>(null);
  if (!seen.current) seen.current = newSeen(done, performance.now());
  const [, tick] = useState(0);
  useEffect(() => { observe(seen.current!, done, performance.now()); tick((n) => n + 1); }, [done]);
  useEffect(() => { const id = setInterval(() => tick((n) => n + 1), 200); return () => clearInterval(id); }, []);
  return estimate(seen.current, total, performance.now());
}
