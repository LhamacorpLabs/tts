import { useEffect, useState } from "react";
import { EffectPreset, Effects, NEUTRAL_EFFECTS, deleteEffectPreset, getEffectPresets, renderAudioUrl, saveEffectPreset } from "../api";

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

// Effects run on the server's CPU against the stored original, so the GPU is never involved and nothing is overwritten.
export default function EffectsPanel({ jobId, filename }: { jobId: string; filename: string }) {
  const [open, setOpen] = useState(false);
  const [fx, setFx] = useState<Effects>(NEUTRAL_EFFECTS);
  const [url, setUrl] = useState<string | null>(null);
  const [presets, setPresets] = useState<EffectPreset[]>([]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => { if (open) getEffectPresets().then(setPresets).catch((e) => setError(e.message)); }, [open]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  const set = <K extends keyof Effects>(key: K, value: Effects[K]) => setFx((cur) => ({ ...cur, [key]: value }));
  async function guard(fn: () => Promise<void>) {
    setBusy(true); setError("");
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const preview = () => guard(async () => setUrl(await renderAudioUrl(jobId, fx)));
  const savePreset = () => guard(async () => {
    const saved = await saveEffectPreset(name.trim(), fx);
    setPresets((cur) => [...cur.filter((p) => p.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name)));
  });
  const removePreset = (id: string) => guard(async () => {
    await deleteEffectPreset(id); setPresets((cur) => cur.filter((p) => p.id !== id));
  });
  const choose = (id: string) => { const p = presets.find((x) => x.id === id); if (p) { setFx({ ...NEUTRAL_EFFECTS, ...p.settings }); setName(p.name); } };
  const selected = presets.find((p) => p.name === name.trim());

  if (!open) return <button className="link" onClick={() => setOpen(true)}>Effects…</button>;
  return (
    <div className="fx">
      <div className="row">
        <label>Preset
          <select value="" onChange={(e) => choose(e.target.value)} aria-label="Effect preset">
            <option value="">{presets.length ? "Load a preset…" : "No saved presets"}</option>
            {presets.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <button className="link" onClick={() => { setFx(NEUTRAL_EFFECTS); setUrl(null); }}>Reset</button>
        <span className="spacer" />
        <button className="link" onClick={() => setOpen(false)}>Close</button>
      </div>
      <div className="fxgrid">
        {SLIDERS.map((s) => (
          <label key={s.key}>{s.label} <span className="val">{fx[s.key]}{s.unit}</span>
            <input type="range" min={s.min} max={s.max} step={s.step} value={fx[s.key]}
              onChange={(e) => set(s.key, Number(e.target.value))} />
          </label>
        ))}
        <label className="inline"><input type="checkbox" checked={fx.telephone} onChange={(e) => set("telephone", e.target.checked)} /> Telephone</label>
        <label className="inline"><input type="checkbox" checked={fx.compress} onChange={(e) => set("compress", e.target.checked)} /> Compressor</label>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row">
        <button className="primary" disabled={busy} onClick={preview}>{busy ? "Rendering…" : "Apply & preview"}</button>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Preset name" maxLength={40} aria-label="Preset name" />
        <button disabled={busy || !name.trim()} onClick={savePreset}>{selected ? "Update preset" : "Save preset"}</button>
        {selected && <button disabled={busy} onClick={() => removePreset(selected.id)}>Delete preset</button>}
      </div>
      {url && (
        <span className="player">
          <audio controls src={url} aria-label="Processed audio" />
          <a href={url} download={`${filename}-fx.wav`}><button>Download</button></a>
        </span>
      )}
    </div>
  );
}
