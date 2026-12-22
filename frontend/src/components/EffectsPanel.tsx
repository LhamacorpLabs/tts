import { useEffect, useState } from "react";
import { EffectPreset, Effects, Job, NEUTRAL_EFFECTS, deleteEffectPreset, fetchAudioUrl, getEffectPresets, isNeutral, renderAudioUrl, saveEffectPreset, saveEffectsClip } from "../api";
import { Avatar, AvatarStack, Icon, fmtDuration, playedBars, speakersOf, waveHeights } from "../ui";
import { BUILT_IN_PRESETS } from "../effectPresets";
import { seekSlider } from "../a11y";
import { useCompare } from "../useCompare";
import CopyTextButton from "./CopyTextButton";

type NumKey = { [K in keyof Effects]: Effects[K] extends number ? K : never }[keyof Effects];
const signed = (unit: string) => (v: number) => `${v > 0 ? "+" : ""}${v}${unit}`;
const percent = (v: number) => `${Math.round(v * 100)}%`;
const SLIDERS: { key: NumKey; label: string; min: number; max: number; step: number; show: (v: number) => string }[] = [
  { key: "speed", label: "Speed", min: 0.5, max: 2, step: 0.05, show: (v) => `${v.toFixed(2)}×` },
  { key: "pitch", label: "Pitch", min: -12, max: 12, step: 1, show: signed(" st") },
  { key: "bass", label: "Bass", min: -12, max: 12, step: 1, show: signed(" dB") },
  { key: "treble", label: "Treble", min: -12, max: 12, step: 1, show: signed(" dB") },
  { key: "reverb", label: "Reverb", min: 0, max: 1, step: 0.05, show: percent },
  { key: "room_size", label: "Room size", min: 0, max: 1, step: 0.05, show: percent },
  { key: "volume", label: "Volume", min: -20, max: 10, step: 1, show: signed(" dB") },
];
const PREVIEW_DELAY_MS = 500;   // long enough that dragging a slider renders once, not at every step
const BARS = 48;

// A slider's fill runs from its neutral point to where it is now, so only what was changed is lit.
function track(value: number, min: number, max: number, neutral: number): string {
  const at = (v: number) => ((v - min) / (max - min)) * 100;
  const from = Math.min(at(value), at(neutral)), to = Math.max(at(value), at(neutral));
  return `linear-gradient(90deg, var(--line2) ${from}%, var(--accent) ${from}%, var(--accent) ${to}%, var(--line2) ${to}%)`;
}
const same = (a: Effects, b: Effects) => (Object.keys(NEUTRAL_EFFECTS) as (keyof Effects)[]).every((k) => a[k] === b[k]);

// Effects run on the server's CPU against the stored original, so the GPU is never involved and nothing is overwritten.
// The parent gives this a new `key` per clip, so switching clips starts from a clean state.
export default function EffectsPanel({ job, onClose, onChange, onSaved, imageFor }: { job: Job | null; onClose: () => void; onChange?: (fx: Effects) => void; onSaved?: (clip: Job) => void; imageFor?: (id: string) => string | null }) {
  const [fx, setFx] = useState<Effects>(NEUTRAL_EFFECTS);
  const [edited, setEdited] = useState<{ url: string; fx: Effects } | null>(null);   // the latest rendering, and what it was made with
  const [original, setOriginal] = useState<string | null>(null);   // the untouched clip, fetched when first played
  const [hear, setHear] = useState<"fx" | "orig">("fx");
  const [presets, setPresets] = useState<EffectPreset[]>([]);
  const [name, setName] = useState("");
  const [naming, setNaming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [savedClip, setSavedClip] = useState(false);
  const [error, setError] = useState("");

  const isOriginal = isNeutral(fx);
  const wantsOriginal = isOriginal || hear === "orig";
  const rendering = !wantsOriginal && !(edited && same(edited.fx, fx));
  const player = useCompare(wantsOriginal ? original : rendering ? null : edited!.url, job?.duration_seconds ?? 0);

  useEffect(() => { getEffectPresets().then(setPresets).catch((e) => setError(e.message)); }, []);
  useEffect(() => () => { if (edited) URL.revokeObjectURL(edited.url); }, [edited]);
  useEffect(() => () => { if (original) URL.revokeObjectURL(original); }, [original]);
  useEffect(() => { onChange?.(fx); }, [fx, onChange]);   // the share dialog offers to share what you hear now
  useEffect(() => { setSavedClip(false); }, [fx]);

  // The preview follows the sliders: render once they have been still for a moment, and drop answers that are out of date.
  useEffect(() => {
    if (!job || isNeutral(fx)) return;
    let stale = false;
    const timer = setTimeout(() => {
      renderAudioUrl(job.id, fx).then((url) => {
        if (stale) return URL.revokeObjectURL(url);
        setError(""); setEdited({ url, fx });
      }).catch((e) => { if (!stale) setError((e as Error).message); });
    }, PREVIEW_DELAY_MS);
    return () => { stale = true; clearTimeout(timer); };
  }, [fx, job?.id]);   // eslint-disable-line react-hooks/exhaustive-deps

  // The original is only fetched once someone wants to hear it.
  useEffect(() => {
    if (!job?.audio_url || !wantsOriginal || !player.playing || original) return;
    fetchAudioUrl(job.audio_url).then(setOriginal).catch((e) => setError((e as Error).message));
  }, [job?.audio_url, wantsOriginal, player.playing, original]);

  const set = <K extends keyof Effects>(key: K, value: Effects[K]) => { setFx((cur) => ({ ...cur, [key]: value })); setHear("fx"); };
  async function guard(fn: () => Promise<void>) {
    setBusy(true); setError("");
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const keepClip = () => job && guard(async () => { onSaved?.(await saveEffectsClip(job.id, fx)); setSavedClip(true); });
  const download = () => job && guard(async () => {
    const url = isOriginal ? await fetchAudioUrl(job.audio_url!) : await renderAudioUrl(job.id, fx);
    const a = document.createElement("a");
    a.href = url; a.download = `${job.voice_label}-${job.id.slice(0, 6)}${isOriginal ? "" : "-fx"}.wav`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  });
  const savePreset = () => guard(async () => {
    const saved = await saveEffectPreset(name.trim(), fx);
    setPresets((cur) => [...cur.filter((p) => p.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name)));
    setNaming(false);
  });
  const removePreset = (id: string) => guard(async () => {
    await deleteEffectPreset(id); setPresets((cur) => cur.filter((p) => p.id !== id)); setName(""); setNaming(false);
  });
  const apply = (settings: Effects, presetName: string) => { setFx(settings); setName(presetName); setNaming(false); setHear("fx"); };
  const reset = () => apply(NEUTRAL_EFFECTS, "");
  const builtIns = BUILT_IN_PRESETS.filter((b) => !presets.some((p) => p.name.toLowerCase() === b.name.toLowerCase()));
  const selectedPreset = presets.find((p) => p.name === name.trim());
  const chip = (label: string, on: boolean, onClick: () => void, key = label) =>
    <button key={key} type="button" className={`fx-chip${on ? " on" : ""}`} aria-pressed={on} onClick={onClick}>{label}</button>;
  const heights = job ? waveHeights(job.id, job.peaks, BARS, 14) : [];
  const played = playedBars(BARS, player.progress);

  return (
    <div className="fx fx-compact">
      <h2 className="sr-only">Effects</h2>
      <div className="fx-head">
        {job && (job.lines
          ? <AvatarStack size={36} speakers={speakersOf(job.lines, imageFor)} />
          : <Avatar name={job.voice_label} size={36} />)}
        <div className="grow">
          <div className="fx-title">{job ? job.voice_label : "Effects"}</div>
          {job && <p className="fx-line" tabIndex={0} aria-label="Text of this clip" title={job.text}>{job.text}</p>}
        </div>
        {job && <CopyTextButton text={job.text} label="Copy full text" onFail={setError} />}
        <button data-autofocus className="icon-btn fx-close" aria-label="Close effects" onClick={onClose}><Icon name="x" /></button>
      </div>
      {!job ? <p className="empty">Select a finished clip to adjust it.</p> : (
        <>
          <div className="fx-player">
            <div className="fx-transport">
              <button type="button" className="play" aria-label={player.playing ? "Pause preview" : "Play preview"} onClick={player.toggle}>
                <Icon name={player.playing ? "pause" : "play"} size={14} /></button>
              <span className="fx-bars" {...seekSlider("Preview position", player.progress, player.seek, player.toggle)} onClick={(e) => { const box = e.currentTarget.getBoundingClientRect(); if (box.width > 0) player.seek((e.clientX - box.left) / box.width); }}>
                {heights.map((h, i) => <i key={i} className={i < played ? "played" : undefined} style={{ height: h }} />)}
              </span>
              <span className="mono small muted">{fmtDuration(player.seconds)}</span>
            </div>
            <div className="seg" role="group" aria-label="Compare">
              <button type="button" aria-pressed={wantsOriginal} onClick={() => setHear("orig")}>Original</button>
              <button type="button" aria-pressed={!wantsOriginal} disabled={isOriginal} onClick={() => setHear("fx")}>{rendering ? "Updating…" : "With effects"}</button>
            </div>
          </div>

          <div className="fx-section">
            <div className="fx-grouphead">Style</div>
            <div className="fx-styles" role="group" aria-label="Effect presets">
              {chip("Original", isOriginal, reset)}
              {builtIns.map((b) => chip(b.name, same(fx, b.settings), () => apply(b.settings, ""), `built-in ${b.name}`))}
              {presets.map((p) => chip(p.name, selectedPreset?.id === p.id, () => apply({ ...NEUTRAL_EFFECTS, ...p.settings }, p.name), p.id))}
              <button type="button" className="fx-chip add" aria-expanded={naming} onClick={() => setNaming((v) => !v)}>{selectedPreset ? "Edit mine" : "+ Save"}</button>
            </div>
            {naming && (
              <div className="fx-save">
                <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Preset name" maxLength={40} aria-label="Preset name" autoFocus />
                <button type="button" className="btn small" disabled={busy || !name.trim()} onClick={savePreset}>{selectedPreset ? "Update preset" : "Save preset"}</button>
                {selectedPreset && <button type="button" className="textbtn danger" disabled={busy} onClick={() => removePreset(selectedPreset.id)}>Delete preset</button>}
              </div>
            )}
          </div>

          <div className="fx-section">
            <div className="fx-grouphead">Fine-tune{!isOriginal && <button type="button" className="textbtn" onClick={reset}>Reset</button>}</div>
            {SLIDERS.map((s) => (
              <div key={s.key} className="fx-row">
                <label htmlFor={`fx-${s.key}`}>{s.label}</label>
                <input id={`fx-${s.key}`} type="range" min={s.min} max={s.max} step={s.step} value={fx[s.key]} style={{ background: track(fx[s.key], s.min, s.max, NEUTRAL_EFFECTS[s.key]) }}
                  onChange={(e) => set(s.key, Number(e.target.value))} />
                <span className={`mono small${fx[s.key] === NEUTRAL_EFFECTS[s.key] ? " muted" : " changed"}`}>{s.show(fx[s.key])}</span>
              </div>
            ))}
            <div className="fx-toggles">
              {chip("Telephone filter", fx.telephone, () => set("telephone", !fx.telephone))}
              {chip("Compressor", fx.compress, () => set("compress", !fx.compress))}
            </div>
          </div>

          {error && <p className="error" role="alert">{error}</p>}
          {savedClip && <p className="muted small" role="status">Saved to your history as a new clip.</p>}
          <div className="fx-footer">
            <div className="btnrow">
              <button type="button" className="btn primary" disabled={busy || isOriginal} onClick={keepClip}>Save as new clip</button>
              <button type="button" className="btn fx-download" aria-label="Download what you are hearing" title="Download" disabled={busy || (isOriginal && !job.audio_url)} onClick={download}><Icon name="download" /></button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
