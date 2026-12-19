import { KeyboardEvent, useCallback, useState } from "react";
import { AppConfig, Job, Voices, cancelJob, createJob, deleteJob, downloadAudio, getJobs, getVoices, retryJob } from "../api";
import EffectsPanel from "../components/EffectsPanel";
import { Avatar, Icon, Wave, fmtDuration } from "../ui";
import { useAudioPlayer } from "../useAudioPlayer";
import { usePoll } from "../usePoll";

function meta(j: Job): string {
  switch (j.state) {
    case "done": return `${j.language.slice(0, 2).toUpperCase()} · ${fmtDuration(j.duration_seconds)}`;
    case "running": return j.progress.total ? `Generating ${j.progress.done}/${j.progress.total}` : "Generating";
    case "queued": return "Waiting";
    case "failed": return "Failed";
    default: return "Cancelled";
  }
}

export default function Studio({ config, isAdmin, initialVoice }: { config: AppConfig; isAdmin: boolean; initialVoice: string | null }) {
  const [voices, setVoices] = useState<Voices | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [all, setAll] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [voice, setVoice] = useState(initialVoice ?? "");   // "preset:aiden" or "clone:<id>"
  const [language, setLanguage] = useState("English");
  const [instruct, setInstruct] = useState("");
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const player = useAudioPlayer();

  const refresh = useCallback(async () => setJobs(await getJobs(all ? 200 : 50, all)), [all]);
  usePoll(refresh, 2000);
  usePoll(async () => { const v = await getVoices(); setVoices(v); setVoice((cur) => cur || `preset:${v.presets[0]?.id ?? ""}`); }, 30000);

  const [kind, voiceId] = voice.split(/:(.*)/s) as [string, string];
  const isPreset = kind === "preset";
  const voiceName = isPreset ? voiceId : voices?.clones.find((c) => c.id === voiceId)?.name ?? "";
  const atLimit = jobs.filter((j) => !all && (j.state === "queued" || j.state === "running")).length >= config.max_queued_per_user;
  const canGenerate = !busy && !!text.trim() && !!voiceId && !atLimit;
  const selected = jobs.find((j) => j.id === selectedId && j.state === "done") ?? jobs.find((j) => j.state === "done") ?? null;

  async function generate() {
    if (!canGenerate) return;
    setBusy(true); setError("");
    try {
      await createJob({ kind, voice: voiceId, text, language, ...(isPreset && instruct.trim() ? { instruct: instruct.trim() } : {}) });
      await refresh();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const onKey = (e: KeyboardEvent) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); generate(); } };
  async function act(fn: () => Promise<unknown>) {
    try { await fn(); await refresh(); } catch (e) { setError((e as Error).message); }
  }

  return (
    <div className="studio">
      <section className="center">
        <h1>Studio</h1>
        <div className="editor">
          <textarea className="main" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey}
            placeholder="Type or paste what you want to hear…" maxLength={config.max_text_chars} rows={5} aria-label="Text" />
          <div className="counter mono">{text.length.toLocaleString()} / {config.max_text_chars.toLocaleString()}</div>
          <div className="toolbar">
            <label className="chip">
              <Avatar name={voiceName || "voice"} size={22} />
              <select value={voice} onChange={(e) => setVoice(e.target.value)} aria-label="Voice">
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
            <label className="chip">
              <select value={language} onChange={(e) => setLanguage(e.target.value)} aria-label="Language">
                {config.languages.map((l) => <option key={l}>{l}</option>)}
              </select>
            </label>
            {isPreset && (
              <label className="chip grow">
                <input value={instruct} onChange={(e) => setInstruct(e.target.value)} placeholder="Style (optional)" aria-label="Style" />
              </label>
            )}
            <span className="spacer" />
            <button className="btn primary" disabled={!canGenerate} onClick={generate}>
              Generate<kbd className="mono" aria-hidden="true">⌘ ↵</kbd>
            </button>
          </div>
        </div>
        {atLimit && <p className="muted">You have {config.max_queued_per_user} jobs waiting; wait for one to finish.</p>}
        {(error || player.error) && <p className="error" role="alert">{error || player.error}</p>}

        <div className="section-head">
          <h2>Recent</h2>
          {isAdmin && <label className="inline"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Everyone's jobs</label>}
          <span className="mono small">{jobs.length} {jobs.length === 1 ? "job" : "jobs"}</span>
        </div>
        {jobs.length === 0 ? <p className="empty">Nothing yet. Your generated audio will show up here.</p> : (
          <div className="list">
            {jobs.map((j) => {
              const active = j.state === "queued" || j.state === "running";
              return (
                <div key={j.id} className={`job ${j.state} ${selected?.id === j.id ? "selected" : ""}`}>
                  {j.state === "done" && j.audio_url ? (
                    <button className="play" aria-label={`${player.playing === j.id ? "Pause" : "Play"} ${j.voice_label}`}
                      onClick={() => player.toggle(j.id, j.audio_url!)}><Icon name={player.playing === j.id ? "pause" : "play"} size={12} /></button>
                  ) : j.state === "running" ? <span className="spinner" aria-hidden="true" />
                    : <span className="lead-icon" aria-hidden="true"><Icon name={j.state === "queued" ? "clock" : "x"} size={15} /></span>}
                  <span className="who"><Avatar name={j.voice_label} /><span className="ellip">{j.voice_label}</span></span>
                  {j.state === "done"
                    ? <button className="excerpt" title={j.text} aria-pressed={selected?.id === j.id} onClick={() => setSelectedId(j.id)}>{j.text}</button>
                    : <span className="excerpt" title={j.text}>{j.state === "failed" ? j.error : j.text}</span>}
                  {j.state === "done" && <Wave seed={j.id} />}
                  <span className={`meta mono ${j.state}`}>{meta(j)}{all ? ` · ${j.owner}` : ""}</span>
                  <span className="acts">
                    {j.state === "done" && j.audio_url && (
                      <button className="icon-btn" aria-label="Download" onClick={() => act(() => downloadAudio(j.audio_url!, `${j.voice_label}-${j.id.slice(0, 6)}.wav`))}><Icon name="download" /></button>
                    )}
                    {(j.state === "failed" || j.state === "cancelled") && (
                      <button className="icon-btn" aria-label="Retry" title="Run this again" onClick={() => act(() => retryJob(j.id))}><Icon name="retry" /></button>
                    )}
                    <button className="icon-btn" aria-label={active ? "Cancel" : "Delete"}
                      onClick={() => act(() => (active ? cancelJob(j.id) : deleteJob(j.id)))}><Icon name={active ? "x" : "trash"} /></button>
                  </span>
                  {j.state === "running" && j.progress.total > 0 && <i className="bar" style={{ width: `${(j.progress.done / j.progress.total) * 100}%` }} />}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <aside className="inspector">
        <EffectsPanel key={selected?.id ?? "none"} job={selected} />
      </aside>
    </div>
  );
}
