import { useEffect, useState } from "react";

// Who handles accounts: "external" is auth-service and its shared login page, "standalone" is the backend itself.
export type Mode = "external" | "standalone";

/** Null while asking. A backend without /api/mode is an external one; while it is down, keep asking. */
export function useMode(): Mode | null {
  const [mode, setMode] = useState<Mode | null>(null);
  useEffect(() => {
    let stopped = false, timer: number | undefined;
    async function ask() {
      try {
        const res = await fetch("/api/mode");
        if (res.status >= 500) throw new Error();
        const body = res.ok ? await res.json() : null;
        if (!stopped) setMode(body?.mode === "standalone" ? "standalone" : "external");
      } catch { if (!stopped) timer = window.setTimeout(ask, 3000); }
    }
    void ask();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, []);
  return mode;
}
