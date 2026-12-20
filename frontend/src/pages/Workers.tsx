import { FormEvent, useCallback, useState } from "react";
import { GpuWorker, ProbeResult, addWorker, getWorkers, probeWorker, removeWorker, updateWorker } from "../api";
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

function WorkerRow({ worker, onChange, onError }: { worker: GpuWorker; onChange: () => Promise<void>; onError: (m: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(worker.name);
  const [url, setUrl] = useState(worker.url);
  const [token, setToken] = useState("");
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<unknown>) {
    setBusy(true); onError("");
    try { await action(); await onChange(); } catch (err) { onError((err as Error).message); } finally { setBusy(false); }
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    await run(async () => {
      await updateWorker(worker.id, { name: name.trim(), url: url.trim(), token: token || undefined });
      setToken(""); setEditing(false); setProbe(null);
    });
  }

  async function remove() {
    const running = worker.job ? ` Its running job ("${worker.job.voice}") will fail and can be retried.` : "";
    if (!window.confirm(`Remove the worker "${worker.name}"?${running}`)) return;
    await run(() => removeWorker(worker.id));
  }

  return (
    <article className={`wcard ${worker.enabled ? "" : "off"}`}>
      <div className="whead">
        <span className={`dot ${worker.state === "online" ? "good live" : worker.state === "offline" ? "bad" : ""}`} />
        <strong>{worker.name}</strong>
        <span className="mono small muted grow">{worker.url}</span>
        <span className="pill">{STATE_LABEL[worker.state]}</span>
      </div>
      <p className="muted small">
        {worker.job ? <>Running a job: {worker.job.voice}</>
          : worker.state === "online" ? <>Idle{worker.loaded ? <> · model loaded: {worker.loaded}</> : null}</>
          : worker.state === "offline" ? "Not answering. Jobs go to the other workers." : null}
      </p>
      {editing && (
        <form className="wedit" onSubmit={save}>
          <label>Name<input value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} /></label>
          <label>Address<input value={url} onChange={(e) => setUrl(e.target.value)} required placeholder="http://192.168.1.20:9000" /></label>
          <label>Token<input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" placeholder="Leave empty to keep the saved token" /></label>
          <div className="btnrow">
            <button type="button" className="btn" disabled={busy}
              onClick={() => run(async () => setProbe(await probeWorker({ url: url.trim(), token, id: worker.id })))}>Test</button>
            <button className="btn light" disabled={busy}>Save</button>
            <button type="button" className="btn" onClick={() => { setEditing(false); setName(worker.name); setUrl(worker.url); setToken(""); }}>Cancel</button>
          </div>
        </form>
      )}
      <ProbeLine result={probe} />
      <div className="wacts">
        {!editing && <button className="btn" disabled={busy}
          onClick={() => run(async () => setProbe(await probeWorker({ url: worker.url, id: worker.id })))}>Test</button>}
        <button className="btn" disabled={busy}
          onClick={() => run(() => updateWorker(worker.id, { enabled: !worker.enabled }))}>{worker.enabled ? "Disable" : "Enable"}</button>
        {!editing && <button className="btn" disabled={busy} onClick={() => setEditing(true)}><Icon name="edit" size={14} />Edit</button>}
        <button className="btn danger" disabled={busy} onClick={remove}><Icon name="trash" size={14} />Remove</button>
      </div>
    </article>
  );
}

export default function Workers() {
  const [workers, setWorkers] = useState<GpuWorker[] | null>(null);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => setWorkers(await getWorkers()), []);
  usePoll(refresh, 5000);

  async function test() {
    setBusy(true); setError("");
    try { setProbe(await probeWorker({ url: url.trim(), token })); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError("");
    try {
      await addWorker({ name: name.trim(), url: url.trim(), token });
      setName(""); setUrl(""); setToken(""); setProbe(null);
      await refresh();
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }

  const online = workers?.filter((w) => w.state === "online").length ?? 0;
  return (
    <div className="studio">
      <section className="center">
        <header className="pagehead"><div><h1>GPU workers</h1>
          <p className="muted">Every enabled worker takes jobs from the same queue. Add a server with its own GPU to work through a backlog faster.</p></div></header>

        <div className="section-head"><h2>Workers</h2><span className="mono small">{workers ? `${online} of ${workers.length} online` : ""}</span></div>
        {workers && workers.length === 0 && <p className="empty">No worker is registered, so jobs wait in the queue. Add one below.</p>}
        <div className="wlist">
          {workers?.map((w) => <WorkerRow key={w.id} worker={w} onChange={refresh} onError={setError} />)}
        </div>
        {error && <p className="error" role="alert">{error}</p>}

        <form className="wadd fx" onSubmit={submit}>
          <h2>Add a worker</h2>
          <label>Name<input value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} placeholder="gpu-2" /></label>
          <label>Address<input value={url} onChange={(e) => setUrl(e.target.value)} required placeholder="http://192.168.178.165:9000" /></label>
          <label>Token<input type="password" value={token} onChange={(e) => setToken(e.target.value)} required autoComplete="off" /></label>
          <p className="muted small">The address and <code>WORKER_TOKEN</code> of a running <code>gpu-worker</code>. Plain http on your local network is fine.</p>
          <ProbeLine result={probe} />
          <div className="btnrow">
            <button type="button" className="btn" disabled={busy || !url.trim()} onClick={test}>Test connection</button>
            <button className="btn light" disabled={busy || !name.trim() || !url.trim() || !token}>Add worker</button>
          </div>
        </form>
      </section>
    </div>
  );
}
