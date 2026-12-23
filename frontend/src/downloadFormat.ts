import { useState } from "react";

export type DownloadFormat = "wav" | "mp3";

const KEY = "tts.downloadFormat";

function saved(): DownloadFormat {
  try { return localStorage.getItem(KEY) === "mp3" ? "mp3" : "wav"; } catch { return "wav"; }
}

/** The audio format last picked for a download, remembered in this browser. */
export function useDownloadFormat() {
  const [format, setFormat] = useState<DownloadFormat>(saved);
  const pick = (next: DownloadFormat) => {
    setFormat(next);
    try { localStorage.setItem(KEY, next); } catch { /* storage is blocked: the choice lasts until the page is left */ }
  };
  return [format, pick] as const;
}
