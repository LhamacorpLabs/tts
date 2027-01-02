import { KeyboardEvent } from "react";
import { MusicLimits, MusicParams } from "../api";
import { SUBMIT_KEYS, fmtDuration } from "../ui";

export interface MusicForm extends Omit<MusicParams, "seed"> { style: string; lyrics: string; seed: string }   // empty seed: a random one

const DEFAULTS: MusicForm = { style: "", lyrics: "", duration: 60, instrumental: false, seed: "", model: "nf4", steps: 30, guidance: 1.7 };
const FORM_KEY = "tts.musicForm";
const MAX_SEED = 2 ** 31 - 1;
export const MODEL_NAMES = { nf4: "4-bit", full: "full" };

// Settings saved for another model (an older song, or a form stored before) fall back to the defaults.
export function currentSettings(p: Partial<Pick<MusicParams, "model" | "steps" | "guidance">>): Pick<MusicParams, "model" | "steps" | "guidance"> {
  return { model: p.model === "full" ? "full" : "nf4", steps: p.steps ?? DEFAULTS.steps, guidance: p.guidance ?? DEFAULTS.guidance };
}
// What made a song, in one line.
export function describeSong(p: MusicParams): string {
  const c = currentSettings(p);
  return `${MODEL_NAMES[c.model]} · ${c.steps} steps · guidance ${c.guidance} · seed ${p.seed}`;
}
export function loadMusicForm(): MusicForm {
  try {
    const f = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(FORM_KEY) ?? "{}") } as MusicForm;
    return { style: f.style, lyrics: f.lyrics, duration: f.duration, instrumental: f.instrumental, seed: f.seed, ...currentSettings(f) };
  } catch { return DEFAULTS; }
}
export function saveMusicForm(form: MusicForm) {
  try { localStorage.setItem(FORM_KEY, JSON.stringify(form)); } catch { /* storage unavailable */ }
}
// Empty when there are no words to lose.
export const musicKey = (f: MusicForm) => (f.style.trim() || f.lyrics.trim() ? JSON.stringify([f.style, f.lyrics]) : "");
export const musicReady = (f: MusicForm) =>
  !!f.style.trim() && (f.instrumental || !!f.lyrics.trim()) && (f.seed === "" || Number(f.seed) <= MAX_SEED);

// What is sent for the form. The typed lyrics stay in it for later, but an instrumental is not sent any words.
export function musicRequest(form: MusicForm, limits: MusicLimits) {
  const { seed, ...rest } = form;
  const lyrics = form.instrumental ? form.lyrics.split("\n").filter((l) => /^\s*\[.*\]\s*$/.test(l)).join("\n") : form.lyrics;
  return { ...rest, duration: clamp(form.duration, limits), lyrics, ...(seed === "" ? {} : { seed: Number(seed) }) };
}
const clamp = (seconds: number, l: MusicLimits) => Math.min(Math.max(seconds, l.min_seconds), l.max_seconds);

export default function MusicEditor({ limits, form, onChange, canSubmit, onGenerate, slots }: {
  limits: MusicLimits; form: MusicForm; onChange: (f: MusicForm) => void; canSubmit: boolean; onGenerate: () => void; slots: string | null
}) {
  const set = <K extends keyof MusicForm>(key: K, value: MusicForm[K]) => onChange({ ...form, [key]: value });
  const duration = clamp(form.duration, limits);
  const ready = canSubmit && musicReady(form);
  const onKey = (e: KeyboardEvent) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if (ready) onGenerate(); } };
  return (
    <div className="editor music" onKeyDown={onKey}>
      <label className="field">Style
        <textarea value={form.style} onChange={(e) => set("style", e.target.value)} rows={2} maxLength={limits.max_style_chars}
          placeholder="Genre, tempo, mood, voice, instruments. E.g. alternative rock, 120 bpm, warm female vocal, clean then overdriven guitars" />
      </label>
      <label className="field">Lyrics
        <textarea value={form.lyrics} onChange={(e) => set("lyrics", e.target.value)} rows={7} maxLength={limits.max_lyrics_chars}
          placeholder={"[verse]\nYour words here\n\n[chorus]\n…"} />
      </label>
      <p className="muted small music-hint">{form.instrumental
        ? "Instrumental: only [section] lines are used, such as [intro] or [breakdown - slow, heavy]."
        : "Mark the parts with [verse], [chorus] and so on. Describe the singing voice in the style."}</p>
      <div className="music-row">
        <button type="button" role="switch" aria-checked={form.instrumental} className={`sw ${form.instrumental ? "on" : ""}`}
          onClick={() => set("instrumental", !form.instrumental)}><b />Instrumental</button>
        <label className="music-length">Longest length <span className="mono">{fmtDuration(duration)}</span>
          <input type="range" aria-label="Longest length" min={limits.min_seconds} max={limits.max_seconds} step={5} value={duration}
            onChange={(e) => set("duration", Number(e.target.value))} />
        </label>
      </div>
      <details className="music-settings">
        <summary>Model settings</summary>
        <div className="music-grid">
          <label className="field">Precision
            <select value={form.model} onChange={(e) => set("model", e.target.value as MusicForm["model"])}>
              <option value="nf4">4-bit (faster)</option>
              <option value="full">Full (much slower)</option>
            </select>
          </label>
          <label className="field">Steps
            <select value={form.steps} onChange={(e) => set("steps", Number(e.target.value))}>
              {[20, 30, 40, 50, 60].map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
          </label>
          <label className="field">Guidance
            <select value={form.guidance} onChange={(e) => set("guidance", Number(e.target.value))}>
              {[1, 1.3, 1.7, 2, 2.5, 3, 4].map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
          </label>
          <label className="field">Seed
            <input inputMode="numeric" value={form.seed} placeholder="Random" onChange={(e) => set("seed", e.target.value.replace(/\D/g, ""))} />
          </label>
        </div>
        <p className="muted small">Keep the seed to compare one change at a time. Full precision uses the uncompressed model.</p>
        {form.seed !== "" && Number(form.seed) > MAX_SEED && <p className="error small">The largest seed is {MAX_SEED}.</p>}
      </details>
      <div className="toolbar">
        <span className="muted small">English only · Made with MiniMax-Music3</span>
        <span className="spacer" />
        {slots && <span className="slots mono small" title="Jobs you can have waiting at once">{slots}</span>}
        <button type="button" className="btn primary" disabled={!ready} onClick={onGenerate}>Generate<kbd className="mono" aria-hidden="true">{SUBMIT_KEYS}</kbd></button>
      </div>
    </div>
  );
}
