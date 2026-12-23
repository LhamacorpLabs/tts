import { useEffect, useState } from "react";

// Who handles accounts: "external" is auth-service and its shared login page, "standalone" is the backend itself.
export type Mode = "external" | "standalone";

/** `mode` is null while asking. A backend without /api/mode is an external one; while it is down, keep asking.
 *  `needsSetup`: standalone with no users yet, until `setupDone` is called. */
export function useMode(): { mode: Mode | null; needsSetup: boolean; setupDone: () => void } {
  const [mode, setMode] = useState<Mode | null>(null);
  const [needsSetup, setNeedsSetup] = useState(false);
  useEffect(() => {
    let stopped = false, timer: number | undefined;
    async function ask() {
      try {
        const res = await fetch("/api/mode");
        if (res.status >= 500) throw new Error();
        const body = res.ok ? await res.json() : null;
        if (!stopped) { setNeedsSetup(body?.setup === true); setMode(body?.mode === "standalone" ? "standalone" : "external"); }
      } catch { if (!stopped) timer = window.setTimeout(ask, 3000); }
    }
    void ask();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, []);
  return { mode, needsSetup, setupDone: () => setNeedsSetup(false) };
}
