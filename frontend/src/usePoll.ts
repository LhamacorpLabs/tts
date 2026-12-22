import { useEffect, useRef } from "react";

const IDLE_MS = 2 * 60 * 1000;   // no mouse/keyboard/touch for this long counts as "not in use"
const STUCK_MS = 60 * 1000;      // a run unanswered for this long no longer holds back the next one

// Runs `fn` now and then every `ms`, but only while the page is in use: the tab is visible and the user has
// interacted within the last IDLE_MS. Polling stops otherwise, and catches up at once when the user returns.
// A tick is skipped while the previous run is still waiting, so a slow server does not collect a pile of requests.
export function usePoll(fn: () => void | Promise<void>, ms: number) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    let stopped = false;
    let lastActive = Date.now();
    let id: ReturnType<typeof setInterval> | undefined;

    const active = () => !document.hidden && Date.now() - lastActive < IDLE_MS;
    let since = 0;   // when the run that is still waiting began; 0 when none is
    const tick = () => {
      if (stopped || !active() || (since && Date.now() - since < STUCK_MS)) return;
      const mine = (since = Date.now());
      new Promise<void>((resolve) => resolve(ref.current())).catch(() => {}).finally(() => { if (since === mine) since = 0; });
    };
    const start = () => { if (id === undefined) { tick(); id = setInterval(() => { if (active()) tick(); else stop(); }, ms); } };
    const stop = () => { if (id !== undefined) { clearInterval(id); id = undefined; } };

    const onActivity = () => { lastActive = Date.now(); if (!document.hidden) start(); };
    const onVisibility = () => { if (document.hidden) stop(); else onActivity(); };

    const events = ["mousemove", "mousedown", "keydown", "touchstart", "scroll", "focus"] as const;
    events.forEach((e) => window.addEventListener(e, onActivity, { passive: true }));
    document.addEventListener("visibilitychange", onVisibility);
    start();
    return () => {
      stopped = true; stop();
      events.forEach((e) => window.removeEventListener(e, onActivity));
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [ms]);
}
