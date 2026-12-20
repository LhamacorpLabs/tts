import { useEffect, useState } from "react";
import { Job } from "../api";
import { Icon, fmtDuration } from "../ui";
import { fmtBytes } from "./StorageMeter";

export type DownloadFormat = "wav" | "mp3";

export default function DownloadDialog({ job, onPick, onCancel }: { job: Job; onPick: (format: DownloadFormat) => void; onCancel: () => void }) {
  const [format, setFormat] = useState<DownloadFormat>("wav");
  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => { if (e.key === "Escape") onCancel(); };
    window.addEventListener("keydown", onEsc);
    return () => window.removeEventListener("keydown", onEsc);
  }, [onCancel]);

  const hint = format === "wav"
    ? `Lossless, studio quality${job.size_bytes ? ` · ${fmtBytes(job.size_bytes)}` : ""}`
    : "Compressed, smaller file that plays everywhere";

  return (
    <div className="modal-scrim" onClick={onCancel}>
      <div className="dialog dldlg" role="dialog" aria-modal="true" aria-labelledby="dl-title" onClick={(e) => e.stopPropagation()}>
        <div className="dialog-head">
          <div>
            <h2 id="dl-title">Download audio</h2>
            <p className="muted">Choose a file format.</p>
          </div>
          <button className="icon-btn" aria-label="Close" onClick={onCancel}><Icon name="x" /></button>
        </div>
        <div className="quote"><span className="eyebrow">{job.voice_label} · {fmtDuration(job.duration_seconds)}</span><span className="txt">{job.text}</span></div>
        <div className="seg" role="group" aria-label="Format">
          <button aria-pressed={format === "wav"} onClick={() => setFormat("wav")}>WAV</button>
          <button aria-pressed={format === "mp3"} onClick={() => setFormat("mp3")}>MP3</button>
        </div>
        <p className="muted small hint">{hint}</p>
        <div className="dialog-actions">
          <button className="btn" onClick={onCancel}>Cancel</button>
          <button className="btn primary" autoFocus onClick={() => onPick(format)}>Download {format.toUpperCase()}</button>
        </div>
      </div>
    </div>
  );
}
