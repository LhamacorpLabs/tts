import { useCallback, useState } from "react";
import { AppConfig, Job, QueueStatus, Voices, cancelJob, createJob, deleteJob, getJobs, getQueue, getVoices } from "../api";
import AudioPlayer from "../components/AudioPlayer";
import EffectsPanel from "../components/EffectsPanel";
import { usePoll } from "../usePoll";

const STATE_LABEL: Record<Job["state"], string> = {
  queued: "Waiting", running: "Generating", done: "Ready", failed: "Failed", cancelled: "Cancelled",
};

export default function Studio({ config, isAdmin }: { config: AppConfig; isAdmin: boolean }) {
  const [voices, setVoices] = useState<Voices | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [queue, setQueue] = useState<QueueStatus | null>(null);
  const [all, setAll] = useState(false);

  const [voice, setVoice] = useState("");          // "preset:aiden" or "clone:<id>"
  const [language, setLanguage] = useState("English");
  const [instruct, setInstruct] = useState("");
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    const [j, q] = await Promise.all([getJobs(all ? 200 : 50, all), getQueue()]);
    setJobs(j); setQueue(q);
  }, [all]);
  usePoll(refresh, 2000);
  usePoll(async () => { const v = await getVoices(); setVoices(v); setVoice((cur) => cur || `preset:${v.presets[0]?.id ?? ""}`); }, 30000);

  const [kind, voiceId] = voice.split(/:(.*)/s) as [string, string];
  const isPreset = kind === "preset";
  const atLimit = jobs.filter((j) => !all && (j.state === "queued" || j.state === "running")).length >= config.max_queued_per_user;

  async function generate() {
    setBusy(true); setError("");
    try {
      await createJob({ kind, voice: voiceId, text, language, ...(isPreset && instruct.trim() ? { instruct: instruct.trim() } : {}) });
      await refresh();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function act(fn: () => Promise<unknown>) {
    try { await fn(); await refresh(); } catch (e) { setError((e as Error).message); }
  }

  return (
    <div className="studio">
      <section className="card editor">
        <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="Type or paste the text to speak…"
          maxLength={config.max_text_chars} rows={8} aria-label="Text" />
        <div className="muted right">{text.length} / {config.max_text_chars}</div>
        <div className="row">
          <label>Voice
            <select value={voice} onChange={(e) => setVoice(e.target.value)}>
              <optgroup label="Preset voices">
                {voices?.presets.map((p) => <option key={p.id} value={`preset:${p.id}`}>{p.name}</option>)}
              </optgroup>
              {!!voices?.clones.length && (
                <optgroup label="My cloned voices">
                  {voices.clones.map((c) => <option key={c.id} value={`clone:${c.id}`}>{c.name}</option>)}
                </optgroup>
              )}
            </select>
          </label>
          <label>Language
            <select value={language} onChange={(e) => setLanguage(e.target.value)}>
              {config.languages.map((l) => <option key={l}>{l}</option>)}
            </select>
          </label>
        </div>
        {isPreset && (
          <label>Style (optional)
            <input value={instruct} onChange={(e) => setInstruct(e.target.value)} placeholder="e.g. sad, whispering, very excited" />
          </label>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="row">
          <button className="primary" disabled={busy || !text.trim() || !voiceId || atLimit} onClick={generate}>Generate</button>
          {atLimit && <span className="muted">You have {config.max_queued_per_user} jobs waiting; wait for one to finish.</span>}
          <span className="spacer" />
          {queue && (
            <span className="muted" title="Jobs waiting in the queue">
              Queue: {Object.entries(queue.queues).map(([k, v]) => `${k} ${v.available + v.inFlight}`).join(" · ")}
              {queue.gpu === false ? " · GPU offline: jobs will wait" : queue.loaded ? ` · model loaded: ${queue.loaded}` : ""}
            </span>
          )}
        </div>
      </section>

      <section className="history">
        <div className="row">
          <h2>History</h2>
          <span className="spacer" />
          {isAdmin && <label className="inline"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Everyone's jobs</label>}
        </div>
        {jobs.length === 0 && <p className="muted">Nothing yet. Your generated audio will show up here.</p>}
        {jobs.map((j) => (
          <article key={j.id} className={`card job ${j.state}`}>
            <div className="row">
              <strong>{j.voice_label}</strong>
              <span className="muted">{j.language}{j.instruct ? ` · ${j.instruct}` : ""}{all ? ` · ${j.owner}` : ""}</span>
              <span className="spacer" />
              <span className={`badge ${j.state}`}>
                {STATE_LABEL[j.state]}{j.state === "running" && j.progress.total ? ` ${j.progress.done}/${j.progress.total}` : ""}
              </span>
            </div>
            <p className="jobtext">{j.text}</p>
            {j.state === "failed" && <p className="error">{j.error}</p>}
            {j.state === "done" && <EffectsPanel jobId={j.id} filename={`${j.voice_label}-${j.id.slice(0, 6)}`} />}
            <div className="row">
              {j.state === "done" && j.audio_url && <AudioPlayer path={j.audio_url} filename={`${j.voice_label}-${j.id.slice(0, 6)}.wav`} />}
              <span className="spacer" />
              {(j.state === "queued" || j.state === "running") && <button onClick={() => act(() => cancelJob(j.id))}>Cancel</button>}
              {(j.state === "done" || j.state === "failed" || j.state === "cancelled") && (
                <button onClick={() => act(() => deleteJob(j.id))}>Delete</button>
              )}
            </div>
          </article>
        ))}
      </section>
    </div>
  );
}
