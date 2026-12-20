import { useEffect, useState } from "react";
import { getQueue, isBackendDown, onBackendDown } from "./api";

const RETRY_MS = [2000, 3000, 5000, 8000, 10000];   // then every 10 s

// True while the backend does not answer. Any call that fails sets it; it keeps probing (with a growing pause)
// until one succeeds, so the page recovers without the user doing anything. `retryNow` probes immediately.
export function useBackendDown() {
  const [down, setDown] = useState(isBackendDown);
  const [attempt, setAttempt] = useState(0);
  const [nextIn, setNextIn] = useState(0);   // seconds until the next automatic probe

  useEffect(() => onBackendDown((d) => { setDown(d); if (!d) setAttempt(0); }), []);

  useEffect(() => {
    if (!down) return;
    const wait = RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)];
    const due = Date.now() + wait;
    const tick = setInterval(() => setNextIn(Math.max(0, Math.ceil((due - Date.now()) / 1000))), 250);
    setNextIn(Math.ceil(wait / 1000));
    const probe = setTimeout(() => { getQueue().catch(() => {}).finally(() => setAttempt((n) => n + 1)); }, wait);
    return () => { clearInterval(tick); clearTimeout(probe); };
  }, [down, attempt]);

  const retryNow = () => { void getQueue().catch(() => {}); };
  return { down, nextIn, retryNow };
}
