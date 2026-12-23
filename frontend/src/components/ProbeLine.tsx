import { ProbeResult } from "../api";

export default function ProbeLine({ result }: { result: ProbeResult | null }) {
  if (!result) return null;
  return (
    <div role="status" className="probe">
      <span className={result.ok ? "ok" : "error"}>{result.message}</span>
      {result.warnings?.map((w) => <span key={w} className="warn">{w}</span>)}
    </div>
  );
}
