import { useCallback, useState } from "react";
import { GpuWorker, ProbeResult, getWorkers, probeWorker, removeWorker, updateWorker } from "../api";
import WorkerDialog from "../components/WorkerDialog";
import { Icon } from "../ui";
import { usePoll } from "../usePoll";

const STATE_LABEL: Record<GpuWorker["state"], string> = {
  online: "Online", offline: "Offline", disabled: "Disabled", starting: "Starting",
};

function ProbeLine({ result }: { result: ProbeResult | null }) {
  if (!result) return null;
  return (
    <div role="status" className="probe">
      <span className={result.ok ? "ok" : "error"}>{result.message}</span>
      {result.warnings?.map((w) => <span key={w} className="warn">{w}</span>)}
    </div>
  );
}

function WorkerRow({ worker, onChange, onError, onEdit }: { worker: GpuWorker; onChange: () => Promise<void>; onError: (m: string) => void; onEdit: () => void }) {
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<unknown>) {
    setBusy(true); onError("");
    try { await action(); await onChange(); } catch (err) { onError((err as Error).message); } finally { setBusy(false); }
  }

  async function remove() {
    const running = worker.job ? ` Its running job ("${worker.job.voice}") will fail and can be retried.` : "";
    if (!window.confirm(`Remove the worker "${worker.name}"?${running}`)) return;
    await run(() => removeWorker(worker.id));
  }

  const { state } = worker;
  return (
    <article className={`w ${state}`}>
      <span className="lead"><Icon name="server" size={20} /><i /></span>
      <div className="title"><strong>{worker.name}</strong><span className="mono">{worker.url}</span></div>
      <div className="meta">
        <span className={`tag ${state === "online" ? "good" : state === "offline" ? "bad" : ""}`}>{STATE_LABEL[state]}</span>
        {worker.job && <span className="tag run"><span className="sp" aria-hidden="true" />Running: {worker.job.voice}</span>}
        {!worker.job && state === "online" && <span className="tag">Idle</span>}
        {state === "online" && worker.loaded && <span className="hint">Model loaded: {worker.loaded}</span>}
        {state === "offline" && <span className="hint">Not answering. Jobs go to the other workers.</span>}
        {state === "disabled" && <span className="hint">{worker.job ? "Finishing its current job, then stops." : "Gets no jobs."}</span>}
      </div>
      <div className="acts">
        <button type="button" role="switch" aria-checked={worker.enabled} className={`sw ${worker.enabled ? "on" : ""}`} disabled={busy}
          onClick={() => run(() => updateWorker(worker.id, { enabled: !worker.enabled }))}><b />Enabled</button>
        <span className="sep" aria-hidden="true" />
        <button className={`btn`} disabled={busy}
          onClick={() => run(async () => setProbe(await probeWorker({ url: worker.url, id: worker.id })))}>Test</button>
        <button className="iconbtn" aria-label="Edit" title="Edit" disabled={busy} onClick={onEdit}><Icon name="edit" size={16} /></button>
        <button className="iconbtn danger" aria-label="Remove" title="Remove" disabled={busy} onClick={remove}><Icon name="trash" size={16} /></button>
      </div>
      <ProbeLine result={probe} />
    </article>
  );
}

export default function Workers() {
  const [workers, setWorkers] = useState<GpuWorker[] | null>(null);
  const [dialog, setDialog] = useState<"add" | GpuWorker | null>(null);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => setWorkers(await getWorkers()), []);
  usePoll(refresh, 5000);

  const online = workers?.filter((w) => w.state === "online").length ?? 0;
  return (
    <div className="studio">
      <section className="center">
        <header className="pagehead"><div><h1>GPU workers</h1>
          <p className="muted">Every enabled worker takes jobs from the same queue. Add a server with its own GPU to work through a backlog faster.</p></div></header>

        <div className="wstats">
          <div className="wstat"><span>Workers online</span><b>{online}<small className="muted"> / {workers?.length ?? 0}</small></b></div>
          <div className="wstat"><span>Running now</span><b>{workers?.filter((w) => w.job).length ?? 0}</b></div>
          <div className="wstat"><span>Enabled</span><b>{workers?.filter((w) => w.enabled).length ?? 0}</b></div>
        </div>
        <div className="section-head"><h2>Workers</h2><span className="mono small">{workers ? `${online} of ${workers.length} online` : ""}</span>
          <button className="btn primary addbtn" onClick={() => setDialog("add")}><Icon name="plus" size={16} />Add worker</button></div>
        {workers && workers.length === 0 && (
          <div className="empty">No worker is registered, so jobs wait in the queue.
            <button className="btn light" onClick={() => setDialog("add")}>Add worker</button></div>
        )}
        <div className="wlist">
          {workers?.map((w) => <WorkerRow key={w.id} worker={w} onChange={refresh} onError={setError} onEdit={() => setDialog(w)} />)}
        </div>
        {error && <p className="error" role="alert">{error}</p>}
      </section>
      {dialog && <WorkerDialog worker={dialog === "add" ? undefined : dialog} onClose={() => setDialog(null)} onSaved={refresh} />}
    </div>
  );
}
