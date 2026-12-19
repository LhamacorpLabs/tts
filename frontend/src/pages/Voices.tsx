import { FormEvent, useCallback, useState } from "react";
import { AppConfig, Voices as VoiceList, deleteVoice, getVoices, uploadVoice } from "../api";
import AudioPlayer from "../components/AudioPlayer";
import { usePoll } from "../usePoll";

export default function Voices({ config }: { config: AppConfig }) {
  const [voices, setVoices] = useState<VoiceList | null>(null);
  const [name, setName] = useState("");
  const [transcript, setTranscript] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => setVoices(await getVoices()), []);
  usePoll(refresh, 60000);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!file) return;
    setBusy(true); setError("");
    try {
      await uploadVoice({ name: name.trim(), transcript: transcript.trim(), consent, file });
      setName(""); setTranscript(""); setFile(null); setConsent(false);
      (e.target as HTMLFormElement).reset();
      await refresh();
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }

  async function remove(id: string, label: string) {
    if (!window.confirm(`Delete the voice "${label}"? This cannot be undone.`)) return;
    try { await deleteVoice(id); await refresh(); } catch (err) { setError((err as Error).message); }
  }

  const { min, max } = config.reference_seconds;
  return (
    <div className="voices">
      <section className="card">
        <h2>Clone a voice</h2>
        <form onSubmit={submit}>
          <label>Name<input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required /></label>
          <label>Recording ({min} to {max} seconds, one speaker, little background noise)
            <input type="file" accept="audio/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} required />
          </label>
          <label>Exact words spoken in the recording
            <textarea value={transcript} onChange={(e) => setTranscript(e.target.value)} rows={3} required />
          </label>
          <label className="consent">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            <span>{config.consent_text}</span>
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <button className="primary" disabled={busy || !consent || !file || !name.trim() || !transcript.trim()}>
            {busy ? "Uploading…" : "Create voice"}
          </button>
        </form>
      </section>

      <section>
        <h2>My voices</h2>
        {voices && voices.clones.length === 0 && <p className="muted">You have no cloned voices yet.</p>}
        {voices?.clones.map((v) => (
          <article key={v.id} className="card">
            <div className="row">
              <strong>{v.name}</strong>
              <span className="spacer" />
              <button onClick={() => remove(v.id, v.name)}>Delete</button>
            </div>
            <p className="muted">“{v.ref_text}”</p>
            <AudioPlayer path={v.audio_url} filename={`${v.name}-reference.wav`} />
          </article>
        ))}
        <h2>Preset voices</h2>
        <p className="muted">{voices?.presets.map((p) => p.name).join(", ")}</p>
      </section>
    </div>
  );
}
