import { FormEvent, useState, useRef } from "react";
import { useModal } from "../a11y";
import { GpuWorker, ProbeResult, addWorker, probeWorker, updateWorker } from "../api";
import { Icon } from "../ui";
import ProbeLine from "./ProbeLine";

export default function WorkerDialog({ worker, music = false, onClose, onSaved }:
  { worker?: GpuWorker; music?: boolean; onClose: () => void; onSaved: () => Promise<void> }) {
  const [name, setName] = useState(worker?.name ?? "");
  const [url, setUrl] = useState(worker?.url ?? "");
  const [token, setToken] = useState("");
  const [musicUrl, setMusicUrl] = useState(worker?.music_url ?? "");
  const [musicProbe, setMusicProbe] = useState<ProbeResult | null>(null);
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const box = useRef<HTMLFormElement>(null);
  useModal(box, onClose);

  async function run(action: () => Promise<void>) {
    setBusy(true); setError("");
    try { await action(); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }

  const test = () => run(async () => {
    setProbe(await probeWorker({ url: url.trim(), token, id: worker?.id }));
    setMusicProbe(music && musicUrl.trim() ? await probeWorker({ url: musicUrl.trim(), token, id: worker?.id, music: true }) : null);
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    return run(async () => {
      const extra = music ? { music_url: musicUrl.trim() } : {};
      if (worker) await updateWorker(worker.id, { name: name.trim(), url: url.trim(), token: token || undefined, ...extra });
      else await addWorker({ name: name.trim(), url: url.trim(), token, ...extra });
      await onSaved();
      onClose();
    });
  }

  const title = worker ? "Edit worker" : "Add a worker";
  return (
    <div className="modal-scrim" onClick={onClose}>
      <form className="dialog wdialog" ref={box} role="dialog" aria-modal="true" aria-labelledby="wdlg-title" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="dialog-head">
          <h2 id="wdlg-title">{title}</h2>
          <button type="button" className="iconbtn" aria-label="Close" onClick={onClose}><Icon name="x" size={16} /></button>
        </div>
        <label>Name<input data-autofocus value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} placeholder="gpu-2" /></label>
        <label>Address<input value={url} onChange={(e) => setUrl(e.target.value)} required placeholder="http://192.168.178.165:9000" /></label>
        <label>Token<input type="password" value={token} onChange={(e) => setToken(e.target.value)} required={!worker} autoComplete="off"
          placeholder={worker ? "Leave empty to keep the saved token" : ""} /></label>
        <p className="muted small">The address and <code>WORKER_TOKEN</code> of a running <code>gpu-worker</code>. Plain http on your local network is fine.</p>
        {music && (
          <label>Music address (optional)<input value={musicUrl} onChange={(e) => setMusicUrl(e.target.value)} placeholder="http://192.168.178.165:9001" /></label>
        )}
        {music && <p className="muted small">A <code>music-worker</code> on the same GPU, with the same token. The two take turns on the card.</p>}
        <ProbeLine result={probe} />
        <ProbeLine result={musicProbe} />
        {error && <p className="error" role="alert">{error}</p>}
        <div className="btnrow">
          <button type="button" className="btn" disabled={busy || !url.trim()} onClick={test}>Test connection</button>
          <button className="btn light" disabled={busy || !name.trim() || !url.trim() || (!worker && !token)}>{worker ? "Save changes" : "Add worker"}</button>
        </div>
      </form>
    </div>
  );
}
