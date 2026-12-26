import { CSSProperties, KeyboardEvent, useState } from "react";
import LanguagePicker from "./LanguagePicker";
import { AppConfig, Job, NewConversation, splitVoice } from "../api";
import { Icon, SUBMIT_KEYS, speakerPalette } from "../ui";
import TonePicker from "./TonePicker";
import VoiceBar, { VoiceOption } from "./VoiceBar";

// `voice` is "preset:aiden" or "clone:<id>", as in the single-voice editor; empty until one is picked.
export interface Line { id: number; voice: string; text: string; tone: string }
export interface ScriptDraft { lines: Line[]; gap: number }

const KEY = "tts.script";
let nextId = 0;
const newLine = (voice = "", text = "", tone = ""): Line => ({ id: nextId++, voice, text, tone });
const emptyDraft = (): ScriptDraft => ({ lines: [newLine(), newLine()], gap: 0.4 });

export function loadScript(): ScriptDraft {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as ScriptDraft | null;
    if (saved?.lines?.length) return { gap: saved.gap ?? 0.4, lines: saved.lines.map((l) => newLine(l.voice, l.text, l.tone)) };
  } catch { /* storage unavailable or damaged */ }
  return emptyDraft();
}
export function saveScript(draft: ScriptDraft) {
  try { localStorage.setItem(KEY, JSON.stringify(draft)); } catch { /* storage unavailable */ }
}
export const draftFromJob = (job: Job): ScriptDraft => ({
  gap: job.gap_seconds ?? 0.4,
  lines: (job.lines ?? []).map((l) => newLine(`${l.kind}:${l.voice}`, l.text, l.instruct ?? "")),
});

// A line without a name carries on what the previous speaker was saying.
export function parseScript(source: string): { name: string; text: string }[] {
  const turns: { name: string; text: string }[] = [];
  for (const row of source.split("\n").map((r) => r.trim()).filter(Boolean)) {
    const match = row.match(/^([^:]{1,60}):(?:\s+|$)(.*)$/);
    if (match) turns.push({ name: match[1].trim(), text: match[2] });
    else if (turns.length) turns[turns.length - 1].text = `${turns[turns.length - 1].text} ${row}`.trim();
  }
  return turns.filter((t) => t.text);
}

export default function ConversationEditor({ config, draft, onChange, options, onFavorite, ready, language, onLanguage, canSubmit, onGenerate, slots }: {
  config: AppConfig; draft: ScriptDraft; onChange: (d: ScriptDraft) => void; options: VoiceOption[]; onFavorite: (v: string, favorite: boolean) => void; ready: boolean
  language: string; onLanguage: (l: string) => void; canSubmit: boolean; onGenerate: (lines: NewConversation["lines"]) => void; slots: string | null
}) {
  const [pasting, setPasting] = useState(false);
  const [source, setSource] = useState("");
  const [cast, setCast] = useState<Record<string, string>>({});   // pasted name -> voice

  const presets = options.filter((o) => o.value.startsWith("preset:"));
  const fallback = (i: number) => (presets[i % presets.length] ?? options[i % options.length])?.value ?? "";
  // A line with no voice picked yet takes turns between the first two presets.
  const voiceOf = (line: Line, index: number) => line.voice || fallback(index % 2);
  const known = (voice: string) => options.some((o) => o.value === voice);

  const turns = parseScript(source);
  const names = [...new Set(turns.map((t) => t.name))];
  const castFor = (name: string) => cast[name] ?? options.find((o) => o.name.toLowerCase() === name.toLowerCase())?.value ?? fallback(names.indexOf(name));

  const { lines, gap } = draft;
  const filled = lines.map((line, i) => ({ ...line, voice: voiceOf(line, i), text: line.text.trim() })).filter((l) => l.text);
  const chars = filled.reduce((sum, l) => sum + l.text.length, 0);
  const voices = new Set(lines.map(voiceOf)).size;
  // The same colours the finished waveform will have. Only lines with text are sent, so they decide the order.
  const palette = speakerPalette([...filled.map((l) => l.voice), ...lines.map(voiceOf)]);
  const missing = ready && filled.some((l) => !known(l.voice));
  const tooLong = chars > config.max_conversation_chars;
  const lineTooLong = filled.some((l) => l.text.length > config.max_text_chars);
  const canGenerate = canSubmit && ready && filled.length > 0 && !missing && !tooLong && !lineTooLong && filled.length <= config.max_conversation_lines;
  const hasText = lines.some((l) => l.text);

  const patch = (id: number, change: Partial<Line>) => onChange({ gap, lines: lines.map((l) => (l.id === id ? { ...l, ...change } : l)) });
  // The new line goes to whoever spoke before the last one, as conversations tend to take turns.
  const addLine = () => onChange({ gap, lines: [...lines, newLine(lines.length > 1 ? voiceOf(lines[lines.length - 2], lines.length - 2) : "")] });
  function usePasted() {
    onChange({ gap, lines: turns.slice(0, config.max_conversation_lines).map((t) => newLine(castFor(t.name), t.text)) });
    setPasting(false); setSource(""); setCast({});
  }
  function generate() {
    if (!canGenerate) return;
    onGenerate(filled.map((l) => {
      const [kind, voice] = splitVoice(l.voice);
      return { kind, voice, text: l.text, ...(kind === "preset" && l.tone.trim() ? { instruct: l.tone.trim() } : {}) };
    }));
  }
  const onKey = (e: KeyboardEvent) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); generate(); } };

  return (
    <div className="editor" role="group" aria-label="Conversation" onKeyDown={onKey}>
      <div className="script-head">
        <b>Script</b>
        <span className="muted small">{lines.length} {lines.length === 1 ? "line" : "lines"}, {voices} {voices === 1 ? "voice" : "voices"}</span>
        <span className="spacer" />
        <button type="button" className="btn small" aria-expanded={pasting} onClick={() => setPasting(!pasting)}>Paste script</button>
      </div>
      {pasting && (
        <div className="script-paste">
          <label>One line per turn, as “Name: words”
            <textarea rows={6} value={source} onChange={(e) => setSource(e.target.value)} placeholder={"Ana: Did you see the release?\nBen: Not yet. What changed?"} />
          </label>
          <div className="script-cast">
            <span className="small muted">{names.length ? "Who speaks with which voice" : "The speakers you paste appear here."}</span>
            {names.map((name) => (
              <div key={name}><span className="ellip">{name}</span>
                <div className="grow"><VoiceBar compact label={`Voice for ${name}`} value={castFor(name)} options={options} onFavorite={onFavorite} onChange={(v) => setCast({ ...cast, [name]: v })} /></div>
              </div>
            ))}
            {turns.length > config.max_conversation_lines && <span className="small error">Only the first {config.max_conversation_lines} lines will be used.</span>}
            <button type="button" className="btn light" disabled={!turns.length} onClick={usePasted}>Replace lines with this</button>
          </div>
        </div>
      )}
      {lines.map((line, i) => {
        const voice = voiceOf(line, i);
        return (
          <div className="script-line" key={line.id} style={{ "--spk": palette.get(voice) } as CSSProperties}>
            <div className="script-voice"><VoiceBar compact label={`Voice of line ${i + 1}`} value={voice} options={options} onFavorite={onFavorite} onChange={(v) => patch(line.id, { voice: v })} /></div>
            <textarea className="script-text" rows={1} value={line.text} placeholder="What do they say?" aria-label={`Text of line ${i + 1}`}
              maxLength={config.max_text_chars} onChange={(e) => patch(line.id, { text: e.target.value })} />
            <div className="script-tone">
              {voice.startsWith("clone:")
                ? <span className="muted small">Cloned voice: no tone</span>
                : <div className="tonefield">
                    <input value={line.tone} placeholder="Tone (optional)" aria-label={`Tone of line ${i + 1}`} onChange={(e) => patch(line.id, { tone: e.target.value })} />
                    <TonePicker label={`Tone presets for line ${i + 1}`} value={line.tone} onChange={(tone) => patch(line.id, { tone })} />
                  </div>}
            </div>
            <button type="button" className="icon-btn" aria-label={`Remove line ${i + 1}`} disabled={lines.length === 1}
              onClick={() => onChange({ gap, lines: lines.filter((l) => l.id !== line.id) })}><Icon name="x" /></button>
          </div>
        );
      })}
      <div className="script-add">
        <button type="button" className="btn" disabled={lines.length >= config.max_conversation_lines} onClick={addLine}><Icon name="plus" size={14} />Add line</button>
      </div>
      {missing && <p className="error small script-add" role="alert">A voice in this script is no longer available. Pick another for that line.</p>}
      {lineTooLong && <p className="error small script-add" role="alert">Each line can be at most {config.max_text_chars} characters.</p>}
      <div className="toolbar">
        <LanguagePicker value={language} options={config.languages} onChange={onLanguage} />
        <label className="chip">
          Pause
          <input type="range" min="0" max="1.5" step="0.1" value={gap} aria-label="Pause between lines in seconds" onChange={(e) => onChange({ lines, gap: Number(e.target.value) })} />
          <span className="mono small">{gap.toFixed(1)} s</span>
        </label>
        <button type="button" className={`btn small clear${hasText ? " show" : ""}`} disabled={!hasText} aria-hidden={!hasText}
          onClick={() => onChange({ ...emptyDraft(), gap })} aria-label="Clear script"><Icon name="x" size={14} />Clear</button>
        <span className="spacer" />
        {slots && <span className="slots mono small" title="Jobs you can have waiting at once">{slots}</span>}
        <span className={`counter mono${tooLong ? " error" : ""}`}>{chars.toLocaleString()} / {config.max_conversation_chars.toLocaleString()}</span>
        <button type="button" className="btn primary" disabled={!canGenerate} onClick={generate}>
          Generate<kbd className="mono" aria-hidden="true">{SUBMIT_KEYS}</kbd>
        </button>
      </div>
    </div>
  );
}
