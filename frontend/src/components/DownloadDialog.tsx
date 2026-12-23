import { useRef } from "react";
import { useModal } from "../a11y";
import { Job } from "../api";
import { Icon, fmtDuration } from "../ui";
import DownloadSplit from "./DownloadSplit";
import { fmtBytes } from "./StorageMeter";

import { DownloadFormat, useDownloadFormat } from "../downloadFormat";

export default function DownloadDialog({ job, onPick, onCancel }: { job: Job; onPick: (format: DownloadFormat) => void; onCancel: () => void }) {
  const [format, setFormat] = useDownloadFormat();
  const box = useRef<HTMLDivElement>(null);
  useModal(box, onCancel);

  const hint = format === "wav"
    ? `Lossless, studio quality${job.size_bytes ? ` · ${fmtBytes(job.size_bytes)}` : ""}`
    : "Compressed, smaller file that plays everywhere";

  return (
    <div className="modal-scrim" onClick={onCancel}>
      <div className="dialog dldlg" ref={box} role="dialog" aria-modal="true" aria-labelledby="dl-title" onClick={(e) => e.stopPropagation()}>
        <div className="dialog-head">
          <div>
            <h2 id="dl-title">Download audio</h2>
          </div>
          <button className="icon-btn" aria-label="Close" onClick={onCancel}><Icon name="x" /></button>
        </div>
        <div className="quote"><span className="eyebrow">{job.voice_label} · {fmtDuration(job.duration_seconds)}</span><span className="txt">{job.text}</span></div>
        <DownloadSplit format={format} onFormat={setFormat}>
          <button type="button" className="btn primary dlbtn-main" data-autofocus onClick={() => onPick(format)}><Icon name="download" /> Download</button>
        </DownloadSplit>
        <p className="muted small hint">{hint}</p>
      </div>
    </div>
  );
}
