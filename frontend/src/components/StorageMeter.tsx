import { Storage } from "../api";

// Decimal units, to match the backend's STORAGE_QUOTA_MB.
export function fmtBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  const mb = bytes / 1e6;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

export type StorageLevel = "ok" | "warn" | "full";

export function storageLevel(s: Storage | null): StorageLevel {
  if (!s || !s.quota_bytes) return "ok";
  const share = s.used_bytes / s.quota_bytes;
  return share >= 1 ? "full" : share >= 0.8 ? "warn" : "ok";
}

function breakdownText(s: Storage): string {
  const b = s.breakdown;
  return b ? `Audio ${fmtBytes(b.audio)} · Cloned voices ${fmtBytes(b.voices)} · Share copies ${fmtBytes(b.share_copies)}`
           : "Storage used by your audio, cloned voices and share copies";
}

// How much of their storage the person has used. Nothing is shown while the usage is unknown or when there is no limit.
export default function StorageMeter({ storage }: { storage: Storage | null }) {
  if (!storage || !storage.quota_bytes) return null;
  const level = storageLevel(storage);
  const percent = Math.min(100, Math.round((storage.used_bytes / storage.quota_bytes) * 100));
  return (
    <span className={`pill mono small storage ${level}`} title={breakdownText(storage)}>
      {level === "full" ? `Storage full · ${fmtBytes(storage.quota_bytes)}` : `${fmtBytes(storage.used_bytes)} of ${fmtBytes(storage.quota_bytes)}`}
      <span className="meter" role="progressbar" aria-label="Storage used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><i style={{ width: `${percent}%` }} /></span>
    </span>
  );
}
