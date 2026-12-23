import { ReactNode } from "react";
import { DownloadFormat } from "../downloadFormat";

const FORMATS = [{ id: "wav", note: "lossless" }, { id: "mp3", note: "smaller file" }] as const;

/** The download action (a link or a button, classed "btn primary dlbtn-main") with the format switch inside it. */
export default function DownloadSplit({ format, onFormat, children }: { format: DownloadFormat; onFormat: (format: DownloadFormat) => void; children: ReactNode }) {
  return (
    <div className="dlbtn">
      {children}
      <div className="dlbtn-formats" role="group" aria-label="Format">
        {FORMATS.map((f) => (
          <button key={f.id} type="button" title={`${f.id.toUpperCase()}, ${f.note}`} aria-pressed={format === f.id} onClick={() => onFormat(f.id)}>.{f.id}</button>
        ))}
      </div>
    </div>
  );
}
