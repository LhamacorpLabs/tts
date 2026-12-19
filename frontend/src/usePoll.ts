import { useEffect, useRef } from "react";

// Runs `fn` now and then every `ms` while the page is visible.
export function usePoll(fn: () => void | Promise<void>, ms: number) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    let stopped = false;
    const tick = () => { if (!stopped && !document.hidden) Promise.resolve(ref.current()).catch(() => {}); };
    tick();
    const id = setInterval(tick, ms);
    return () => { stopped = true; clearInterval(id); };
  }, [ms]);
}
