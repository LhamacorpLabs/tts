import { useEstimate } from "../genProgress";
import { waveHeights } from "../ui";

const RING = 2 * Math.PI * 16;
const BARS = 22;

// The leading ring of a running job: the share done, or a spinning arc while that is not known.
export function GenRing({ done, total }: { done: number; total: number }) {
  const pct = useEstimate(done, total);
  return (
    <span className="gen-ring" aria-hidden="true">
      <svg width="38" height="38" viewBox="0 0 38 38">
        <circle cx="19" cy="19" r="16" className="track" />
        <circle cx="19" cy="19" r="16" className={pct === null ? "arc spin" : "arc"}
          strokeDasharray={pct === null ? `${RING * 0.28} ${RING}` : RING} strokeDashoffset={pct === null ? 0 : RING * (1 - pct / 100)} />
      </svg>
      {pct !== null && <b className="mono">{Math.round(pct)}</b>}
    </span>
  );
}

// The waveform of the clip being made: its bars rise from left to right as the job advances.
export function GenWave({ id, done, total }: { id: string; done: number; total: number }) {
  const pct = useEstimate(done, total);
  const full = waveHeights(id, null, BARS, 9);
  const pos = ((pct ?? 0) / 100) * BARS;
  return (
    <span className={`wave gen${pct === null ? " indet" : ""}`} aria-hidden="true">
      {full.map((h, i) => {
        const k = pct === null ? 1 : Math.max(0, Math.min(1, pos - i));
        return <i key={i} className={k > 0 ? "on" : undefined} style={pct === null ? { height: h, ["--i" as string]: i } : { height: 3 + (h - 3) * k }} />;
      })}
    </span>
  );
}
