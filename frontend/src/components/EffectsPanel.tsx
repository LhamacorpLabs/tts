import { useEffect, useState } from "react";
import { Icon } from "../ui";
import { EffectPreset, Effects, Job, NEUTRAL_EFFECTS, deleteEffectPreset, getEffectPresets, renderAudioUrl, saveEffectPreset } from "../api";
import { Avatar, fmtDuration } from "../ui";

type NumKey = { [K in keyof Effects]: Effects[K] extends number ? K : never }[keyof Effects];
const SLIDERS: { key: NumKey; label: string; min: number; max: number; step: number; unit: string }[] = [
  { key: "speed", label: "Speed", min: 0.5, max: 2, step: 0.05, unit: "×" },
  { key: "pitch", label: "Pitch", min: -12, max: 12, step: 1, unit: " st" },
  { key: "bass", label: "Bass", min: -12, max: 12, step: 1, unit: " dB" },
  { key: "treble", label: "Treble", min: -12, max: 12, step: 1, unit: " dB" },
  { key: "reverb", label: "Reverb", min: 0, max: 1, step: 0.05, unit: "" },
  { key: "room_size", label: "Room size", min: 0, max: 1, step: 0.05, unit: "" },
  { key: "volume", label: "Volume", min: -20, max: 10, step: 1, unit: " dB" },
];

// On a narrow screen this panel sits under the list, so it starts collapsed there.
function useNarrow(): boolean {
  const query = "(max-width: 900px)";
  const [narrow, setNarrow] = useState(() => window.matchMedia?.(query).matches ?? false);
  useEffect(() => {
    const m = window.matchMedia?.(query);
    if (!m) return;
    const on = () => setNarrow(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return narrow;
}

// Effects run on the server's CPU against the stored original, so the GPU is never involved and nothing is overwritten.
// The parent gives this a new `key` per clip, so switching clips starts from a clean state.
export default function EffectsPanel({ job }: { job: Job | null }) {
  const [fx, setFx] = useState<Effects>(NEUTRAL_EFFECTS);
  const [url, setUrl] = useState<string | null>(null);
  const [presets, setPresets] = useState<EffectPreset[]>([]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const narrow = useNarrow();
  const [open, setOpen] = useState(!narrow);
  const shown = open || !narrow;

  useEffect(() => { getEffectPresets().then(setPresets).catch((e) => setError(e.message)); }, []);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  const set = <K extends keyof Effects>(key: K, value: Effects[K]) => setFx((cur) => ({ ...cur, [key]: value }));
  async function guard(fn: () => Promise<void>) {
    setBusy(true); setError("");
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const preview = () => job && guard(async () => setUrl(await renderAudioUrl(job.id, fx)));
  const savePreset = () => guard(async () => {
    const saved = await saveEffectPreset(name.trim(), fx);
    setPresets((cur) => [...cur.filter((p) => p.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name)));
  });
  const removePreset = (id: string) => guard(async () => {
    await deleteEffectPreset(id); setPresets((cur) => cur.filter((p) => p.id !== id)); setName("");
  });
  const choose = (p: EffectPreset) => { setFx({ ...NEUTRAL_EFFECTS, ...p.settings }); setName(p.name); setUrl(null); };
  const reset = () => { setFx(NEUTRAL_EFFECTS); setName(""); setUrl(null); };
  const selectedPreset = presets.find((p) => p.name === name.trim());
  const isOriginal = JSON.stringify(fx) === JSON.stringify(NEUTRAL_EFFECTS);

  return (
    <div className="fx">
      <div>
        {narrow ? (
          <button className="fx-toggle" aria-expanded={shown} onClick={() => setOpen(!shown)}>
            <h2>Effects</h2><span className="chev" data-open={shown}><Icon name="chevron" /></span>
          </button>
        ) : <h2>Effects</h2>}
        {shown && <p className="muted small">Applied to a copy of the audio. The original is never changed.</p>}
      </div>
      {!shown ? null : !job ? <p className="empty">Select a finished clip to adjust it.</p> : (
        <>
          <div className="fx-job"><Avatar name={job.voice_label} size={24} /><span className="grow">{job.voice_label}</span>
            <span className="mono small">{fmtDuration(job.duration_seconds)}</span></div>
          <div className="chips" role="group" aria-label="Effect presets">
            <button className={`pillbtn ${isOriginal ? "on" : ""}`} onClick={reset}>Original</button>
            {presets.map((p) => <button key={p.id} className={`pillbtn ${selectedPreset?.id === p.id ? "on" : ""}`} onClick={() => choose(p)}>{p.name}</button>)}
          </div>
          {SLIDERS.map((s) => (
            <label key={s.key} className="slider">
              <span className="slider-head">{s.label}<span className="val mono">{fx[s.key]}{s.unit}</span></span>
              <input type="range" min={s.min} max={s.max} step={s.step} value={fx[s.key]} onChange={(e) => set(s.key, Number(e.target.value))} />
            </label>
          ))}
          <label className="inline"><input type="checkbox" checked={fx.telephone} onChange={(e) => set("telephone", e.target.checked)} /> Telephone filter</label>
          <label className="inline"><input type="checkbox" checked={fx.compress} onChange={(e) => set("compress", e.target.checked)} /> Compressor</label>
          {error && <p className="error" role="alert">{error}</p>}
          <div className="btnrow">
            <button className="btn" disabled={busy} onClick={preview}>{busy ? "Rendering…" : "Apply & preview"}</button>
          </div>
          {url && (
            <div className="fx-result">
              <audio controls src={url} aria-label="Processed audio" />
              <a className="btn light" href={url} download={`${job.voice_label}-${job.id.slice(0, 6)}-fx.wav`}>Download</a>
            </div>
          )}
          <div className="save">
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Preset name" maxLength={40} aria-label="Preset name" />
            <button className="btn" disabled={busy || !name.trim()} onClick={savePreset}>{selectedPreset ? "Update preset" : "Save preset"}</button>
            {selectedPreset && <button className="textbtn danger" disabled={busy} onClick={() => removePreset(selectedPreset.id)}>Delete preset</button>}
          </div>
        </>
      )}
    </div>
  );
}
