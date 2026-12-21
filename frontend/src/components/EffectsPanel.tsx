import { useEffect, useState } from "react";
import { EffectPreset, Effects, Job, NEUTRAL_EFFECTS, deleteEffectPreset, getEffectPresets, renderAudioUrl, saveEffectPreset, saveEffectsClip } from "../api";
import { Avatar, Icon, Wave, fmtDuration } from "../ui";
import { BUILT_IN_PRESETS } from "../effectPresets";
import CopyTextButton from "./CopyTextButton";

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

const GROUPS: { title: string; keys: string[] }[] = [
  { title: "Tone", keys: ["speed", "pitch"] },
  { title: "Equaliser", keys: ["bass", "treble"] },
  { title: "Space & level", keys: ["reverb", "room_size", "volume"] },
];

// Effects run on the server's CPU against the stored original, so the GPU is never involved and nothing is overwritten.
// The parent gives this a new `key` per clip, so switching clips starts from a clean state.
export default function EffectsPanel({ job, onClose, onChange, onSaved }: { job: Job | null; onClose: () => void; onChange?: (fx: Effects) => void; onSaved?: (clip: Job) => void }) {
  const [fx, setFx] = useState<Effects>(NEUTRAL_EFFECTS);
  const [url, setUrl] = useState<string | null>(null);
  const [original, setOriginal] = useState<string | null>(null);   // the untouched clip, fetched the first time it is compared
  const [hear, setHear] = useState<"fx" | "orig">("fx");
  const [presets, setPresets] = useState<EffectPreset[]>([]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => { getEffectPresets().then(setPresets).catch((e) => setError(e.message)); }, []);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  useEffect(() => () => { if (original) URL.revokeObjectURL(original); }, [original]);
  useEffect(() => { onChange?.(fx); }, [fx, onChange]);   // the share dialog offers to share what you hear now

  const set = <K extends keyof Effects>(key: K, value: Effects[K]) => setFx((cur) => ({ ...cur, [key]: value }));
  async function guard(fn: () => Promise<void>) {
    setBusy(true); setError("");
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const [savedClip, setSavedClip] = useState(false);
  const keepClip = () => job && guard(async () => { onSaved?.(await saveEffectsClip(job.id, fx)); setSavedClip(true); });
  const preview = () => job && guard(async () => { setUrl(await renderAudioUrl(job.id, fx)); setHear("fx"); });
  const listen = (which: "fx" | "orig") => {
    setHear(which);
    if (which === "orig" && !original && job) void guard(async () => setOriginal(await renderAudioUrl(job.id, NEUTRAL_EFFECTS)));
  };
  const savePreset = () => guard(async () => {
    const saved = await saveEffectPreset(name.trim(), fx);
    setPresets((cur) => [...cur.filter((p) => p.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name)));
  });
  const removePreset = (id: string) => guard(async () => {
    await deleteEffectPreset(id); setPresets((cur) => cur.filter((p) => p.id !== id)); setName("");
  });
  const choose = (p: EffectPreset) => { setFx({ ...NEUTRAL_EFFECTS, ...p.settings }); setName(p.name); setUrl(null); };
  const reset = () => { setFx(NEUTRAL_EFFECTS); setName(""); setUrl(null); };
  const builtIns = BUILT_IN_PRESETS.filter((b) => !presets.some((p) => p.name.toLowerCase() === b.name.toLowerCase()));
  const chooseBuiltIn = (b: (typeof BUILT_IN_PRESETS)[number]) => { setFx(b.settings); setName(""); setUrl(null); };   // saving it afterwards makes a preset of your own
  const selectedPreset = presets.find((p) => p.name === name.trim());
  const isOriginal = JSON.stringify(fx) === JSON.stringify(NEUTRAL_EFFECTS);

  return (
    <div className="fx">
      <div className="fx-head">
        <div>
          <h2>Effects</h2>
          <p className="muted small">Applied to a copy. The original is never changed.</p>
        </div>
        <button className="icon-btn fx-close" aria-label="Close effects" onClick={onClose}><Icon name="x" /></button>
      </div>
      {!job ? <p className="empty">Select a finished clip to adjust it.</p> : (
        <>
          <div className="fx-job">
            <div className="fx-jobhead"><Avatar name={job.voice_label} size={24} /><span className="grow">{job.voice_label}</span>
              <span className="mono small">{job.language.slice(0, 2).toUpperCase()} · {fmtDuration(job.duration_seconds)}</span></div>
            <Wave seed={job.id} peaks={job.peaks} count={44} amp={14} big />
            <div className="fx-text">
              <p tabIndex={0} aria-label="Text of this clip">{job.text}</p>
              <CopyTextButton text={job.text} label="Copy full text" onFail={setError} />
            </div>
          </div>
          <div className="chips" role="group" aria-label="Effect presets">
            <button className={`pillbtn ${isOriginal ? "on" : ""}`} onClick={reset}>Original</button>
            {builtIns.map((b) => <button key={b.name} className={`pillbtn ${JSON.stringify(fx) === JSON.stringify(b.settings) ? "on" : ""}`} onClick={() => chooseBuiltIn(b)}>{b.name}</button>)}
            {presets.map((p) => <button key={p.id} className={`pillbtn ${selectedPreset?.id === p.id ? "on" : ""}`} onClick={() => choose(p)}>{p.name}</button>)}
          </div>
          {GROUPS.map((g) => (
            <div key={g.title} className="fx-group">
              <div className="fx-grouphead">{g.title}</div>
              {SLIDERS.filter((s) => g.keys.includes(s.key)).map((s) => (
                <label key={s.key} className="slider">
                  <span className="slider-head">{s.label}<span className="val mono">{fx[s.key]}{s.unit}</span></span>
                  <input type="range" min={s.min} max={s.max} step={s.step} value={fx[s.key]} onChange={(e) => set(s.key, Number(e.target.value))} />
                </label>
              ))}
              {g.title === "Space & level" && <>
                <label className="inline"><input type="checkbox" checked={fx.telephone} onChange={(e) => set("telephone", e.target.checked)} /> Telephone filter</label>
                <label className="inline"><input type="checkbox" checked={fx.compress} onChange={(e) => set("compress", e.target.checked)} /> Compressor</label>
              </>}
            </div>
          ))}
          {error && <p className="error" role="alert">{error}</p>}
          {savedClip && <p className="muted small" role="status">Saved to your history as a new clip.</p>}
          {url && (
            <div className="fx-result">
              <div className="seg" role="group" aria-label="Compare">
                <button type="button" aria-pressed={hear === "orig"} onClick={() => listen("orig")}>Original</button>
                <button type="button" aria-pressed={hear === "fx"} onClick={() => listen("fx")}>With effects</button>
              </div>
              <audio controls src={hear === "orig" && original ? original : url} aria-label={hear === "orig" ? "Original audio" : "Processed audio"} />
              <a className="btn light" href={url} download={`${job.voice_label}-${job.id.slice(0, 6)}-fx.wav`}>Download</a>
            </div>
          )}
          <div className="fx-footer">
          <div className="btnrow">
            <button className="btn primary" disabled={busy} onClick={preview}>{busy ? "Rendering…" : "Apply & preview"}</button>
            <button className="btn" disabled={busy || isOriginal} onClick={keepClip}>Save as new clip</button>
          </div>
          </div>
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
