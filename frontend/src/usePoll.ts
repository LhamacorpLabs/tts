import { useEffect, useRef } from "react";

const IDLE_MS = 2 * 60 * 1000;   // no mouse/keyboard/touch for this long counts as "not in use"

// Runs `fn` now and then every `ms`, but only while the page is in use: the tab is visible and the user has
// interacted within the last IDLE_MS. Polling stops otherwise, and catches up at once when the user returns.
export function usePoll(fn: () => void | Promise<void>, ms: number) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    let stopped = false;
    let lastActive = Date.now();
    let id: ReturnType<typeof setInterval> | undefined;

    const active = () => !document.hidden && Date.now() - lastActive < IDLE_MS;
    const tick = () => { if (!stopped && active()) Promise.resolve(ref.current()).catch(() => {}); };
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
