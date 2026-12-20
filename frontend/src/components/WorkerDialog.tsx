import { FormEvent, useEffect, useState } from "react";
import { GpuWorker, ProbeResult, addWorker, probeWorker, updateWorker } from "../api";
import { Icon } from "../ui";

/** One dialog for both adding a worker and editing an existing one. */
export default function WorkerDialog({ worker, onClose, onSaved }:
  { worker?: GpuWorker; onClose: () => void; onSaved: () => Promise<void> }) {
  const [name, setName] = useState(worker?.name ?? "");
  const [url, setUrl] = useState(worker?.url ?? "");
  const [token, setToken] = useState("");
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onEsc);
    return () => window.removeEventListener("keydown", onEsc);
  }, [onClose]);

  async function run(action: () => Promise<void>) {
    setBusy(true); setError("");
    try { await action(); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }

  const test = () => run(async () => setProbe(await probeWorker({ url: url.trim(), token, id: worker?.id })));

  function submit(e: FormEvent) {
    e.preventDefault();
    return run(async () => {
      if (worker) await updateWorker(worker.id, { name: name.trim(), url: url.trim(), token: token || undefined });
      else await addWorker({ name: name.trim(), url: url.trim(), token });
      await onSaved();
      onClose();
    });
  }

  const title = worker ? "Edit worker" : "Add a worker";
  return (
    <div className="modal-scrim" onClick={onClose}>
      <form className="dialog wdialog" role="dialog" aria-modal="true" aria-labelledby="wdlg-title" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="dialog-head">
          <h2 id="wdlg-title">{title}</h2>
          <button type="button" className="iconbtn" aria-label="Close" onClick={onClose}><Icon name="x" size={16} /></button>
        </div>
        <label>Name<input autoFocus value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} placeholder="gpu-2" /></label>
        <label>Address<input value={url} onChange={(e) => setUrl(e.target.value)} required placeholder="http://192.168.178.165:9000" /></label>
        <label>Token<input type="password" value={token} onChange={(e) => setToken(e.target.value)} required={!worker} autoComplete="off"
          placeholder={worker ? "Leave empty to keep the saved token" : ""} /></label>
        <p className="muted small">The address and <code>WORKER_TOKEN</code> of a running <code>gpu-worker</code>. Plain http on your local network is fine.</p>
        {probe && (
          <div role="status" className="probe">
            <span className={probe.ok ? "ok" : "error"}>{probe.message}</span>
            {probe.warnings?.map((w) => <span key={w} className="warn">{w}</span>)}
          </div>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="btnrow">
          <button type="button" className="btn" disabled={busy || !url.trim()} onClick={test}>Test connection</button>
          <button className="btn light" disabled={busy || !name.trim() || !url.trim() || (!worker && !token)}>{worker ? "Save changes" : "Add worker"}</button>
        </div>
      </form>
    </div>
  );
}
