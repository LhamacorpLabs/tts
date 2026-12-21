import { useId, useState } from "react";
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

const KINDS = [
  { key: "audio", label: "Audio" },
  { key: "voices", label: "Cloned voices" },
  { key: "share_copies", label: "Share copies" },
] as const;

function BreakdownCard({ id, storage }: { id: string; storage: Storage }) {
  const b = storage.breakdown!;
  const quota = storage.quota_bytes;
  const left = Math.max(0, quota - storage.used_bytes);
  const percent = (bytes: number) => Math.min(100, (bytes / quota) * 100);
  return (
    <div role="tooltip" id={id} className="storage-card">
      <div className="storage-card-head"><span className="eyebrow">Storage</span><span className="storage-left">{fmtBytes(left)} left</span></div>
      <div className="storage-total">{fmtBytes(storage.used_bytes)}<small> of {fmtBytes(quota)}</small></div>
      <div className="storage-bar" aria-hidden="true">
        {KINDS.map((k) => b[k.key] > 0 && <i key={k.key} className={`kind-${k.key}`} style={{ width: `${percent(b[k.key])}%` }} />)}
      </div>
      <ul className="storage-rows">
        {KINDS.map((k) => (
          <li key={k.key} className={b[k.key] === 0 ? "none" : undefined}>
            <span className={`swatch kind-${k.key}`} aria-hidden="true" /><span className="grow">{k.label}</span>
            <span className="mono small">{fmtBytes(b[k.key])}</span><span className="mono small muted pct">{Math.round(percent(b[k.key]))}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// How much of their storage the person has used, with what it is made of in a card on hover, focus or tap.
// Nothing is shown while the usage is unknown or when there is no limit.
export default function StorageMeter({ storage, variant = "pill" }: { storage: Storage | null; variant?: "pill" | "side" }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!storage || !storage.quota_bytes) return null;
  const level = storageLevel(storage);
  const percent = Math.min(100, Math.round((storage.used_bytes / storage.quota_bytes) * 100));
  const used = `${fmtBytes(storage.used_bytes)} of ${fmtBytes(storage.quota_bytes)}`;
  if (variant === "side") {
    return (
      <div className={`storage-side ${level}`} onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
        <button type="button" aria-label={`Storage: ${used} used`} aria-describedby={storage.breakdown && open ? id : undefined} aria-expanded={storage.breakdown ? open : undefined}
          onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onClick={() => setOpen((o) => !o)}
          onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}>
          <span className="qrow"><span>{level === "full" ? "Storage full" : "Storage"}</span><span className="mono">{level === "full" ? fmtBytes(storage.quota_bytes) : `${fmtBytes(storage.used_bytes)} / ${fmtBytes(storage.quota_bytes)}`}</span></span>
          <span className="qbar" aria-hidden="true"><i style={{ width: `${percent}%` }} /></span>
        </button>
        {open && storage.breakdown && <BreakdownCard id={id} storage={storage} />}
      </div>
    );
  }
  return (
    <span className="storage-wrap" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button type="button" className={`pill mono small storage ${level}`} aria-label={`Storage: ${used} used`}
        aria-describedby={storage.breakdown && open ? id : undefined} aria-expanded={storage.breakdown ? open : undefined}
        onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}>
        {level === "full" ? `Storage full · ${fmtBytes(storage.quota_bytes)}` : used}
        <span className="meter" aria-hidden="true"><i style={{ width: `${percent}%` }} /></span>
      </button>
      {open && storage.breakdown && <BreakdownCard id={id} storage={storage} />}
    </span>
  );
}
