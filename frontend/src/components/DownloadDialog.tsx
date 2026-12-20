import { useEffect } from "react";

export type DownloadFormat = "wav" | "mp3";

const FORMATS: { id: DownloadFormat; label: string; note: string }[] = [
  { id: "wav", label: "WAV", note: "Lossless, larger file" },
  { id: "mp3", label: "MP3", note: "Smaller file" },
];

export default function DownloadDialog({ onPick, onCancel }: { onPick: (format: DownloadFormat) => void; onCancel: () => void }) {
  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => { if (e.key === "Escape") onCancel(); };
    window.addEventListener("keydown", onEsc);
    return () => window.removeEventListener("keydown", onEsc);
  }, [onCancel]);

  return (
    <div className="modal-scrim" onClick={onCancel}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="dl-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="dl-title">Download as…</h2>
        <div className="fmt-options">
          {FORMATS.map((f, i) => (
            <button key={f.id} className="btn fmt-option" autoFocus={i === 0} onClick={() => onPick(f.id)}>
              <strong>{f.label}</strong><small className="muted">{f.note}</small>
            </button>
          ))}
        </div>
        <div className="dialog-actions"><button className="btn" onClick={onCancel}>Cancel</button></div>
      </div>
    </div>
  );
}
