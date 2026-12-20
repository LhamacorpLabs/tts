import { useEffect, useState } from "react";
import { usePoll } from "./usePoll";

const CHECK_MS = 5 * 60 * 1000;

// True once the server is running a different build than this page was loaded from. Checked every few minutes
// while the page is in use, and when a lazy chunk of the old build no longer exists (Vite's preload error).
export function useNewVersion(): boolean {
  const [stale, setStale] = useState(false);

  usePoll(async () => {
    const res = await fetch(`/version.json?_=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) return;
    const body = await res.json().catch(() => null);   // dev server answers with index.html: ignore
    if (body && typeof body.version === "string" && body.version !== __APP_VERSION__) setStale(true);
  }, CHECK_MS);

  useEffect(() => {
    const onPreloadError = () => setStale(true);
    window.addEventListener("vite:preloadError", onPreloadError);
    return () => window.removeEventListener("vite:preloadError", onPreloadError);
  }, []);

  return stale;
}
