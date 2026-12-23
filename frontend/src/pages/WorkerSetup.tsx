import { FormEvent, useEffect, useState } from "react";
import { ProbeResult, addWorker, getWorkers, probeWorker } from "../api";
import CopyTextButton from "../components/CopyTextButton";
import ProbeLine from "../components/ProbeLine";
import { Mark } from "../ui";

// getRandomValues, unlike randomUUID, also works over plain http on a LAN address.
const newToken = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");

/** The second step of the first-run setup: connect a GPU worker. Skipped when one is already registered
 *  (WORKER_TOKEN was set). The app cannot hand the token to the worker, so the person puts it there. */
export default function WorkerSetup({ onDone }: { onDone: () => void }) {
  const [needed, setNeeded] = useState(false);
  const [token, setToken] = useState(newToken);
  const [url, setUrl] = useState("http://tts-gpu-worker:9000");
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    getWorkers().then((workers) => (workers.length ? onDone() : setNeeded(true)), () => setNeeded(true));
  }, [onDone]);

  async function run(action: () => Promise<void>) {
    setBusy(true); setError("");
    try { await action(); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }
  const test = () => run(async () => setProbe(await probeWorker({ url: url.trim(), token: token.trim() })));
  function save(e: FormEvent) {
    e.preventDefault();
    return run(async () => {
      // A restart of the backend with WORKER_TOKEN now set may have registered it already.
      const known = await getWorkers();
      if (!known.length) await addWorker({ name: "default", url: url.trim(), token: token.trim() });
      onDone();
    });
  }

  if (!needed) return <p className="muted pad" role="status">Loading…</p>;
  const line = `WORKER_TOKEN=${token.trim()}`;
  return (
    <div className="verify-page">
      <div className="verify-brand"><Mark /><span>TTS Studio</span></div>
      <main className="verify" aria-labelledby="worker-title">
        <div>
          <h1 id="worker-title">Connect your GPU worker</h1>
          <p className="soft">The worker turns text into speech. It and TTS Studio share a secret token, and here is a new one.</p>
        </div>
        <form className="account-card fx" onSubmit={save}>
          <label className="step"><span className="stephead">Token</span><input autoComplete="off" spellCheck={false} className="mono" required value={token} onChange={(e) => { setToken(e.target.value); setProbe(null); }} />
            <span className="muted small">Already have a worker running? Paste its token instead.</span></label>
          <div className="tokenline"><code className="mono">{line}</code><CopyTextButton text={line} label="Copy the line" onFail={setError} /></div>
          <p className="muted small">Put that line in <code>.env</code> and run <code>docker compose --profile gpu up -d tts-gpu-worker</code>. On another machine, put it in <code>gpu-worker/.env</code> there, run <code>docker compose up -d --no-build</code> in that folder and use that machine's address below.</p>
          <label className="step"><span className="stephead">Worker address</span><input required value={url} onChange={(e) => { setUrl(e.target.value); setProbe(null); }} /></label>
          <ProbeLine result={probe} />
          {error && <p className="error" role="alert">{error}</p>}
          <div className="btnline">
            <button type="button" className="btn" disabled={busy || !url.trim() || !token.trim()} onClick={test}>Test connection</button>
            <button className="btn primary" disabled={busy}>Save and continue</button>
          </div>
          <p className="muted small">The first image and model downloads take a while; you can save before the worker answers, and jobs wait for it.</p>
        </form>
        <button type="button" className="textbtn underline" onClick={onDone}>Skip, I'll add it later on the GPUs page</button>
      </main>
    </div>
  );
}
