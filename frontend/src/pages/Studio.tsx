import { KeyboardEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AppConfig, Effects, Job, NEUTRAL_EFFECTS, Voices, cancelJob, createConversation, createJob, deleteJob, downloadAudio, emptyTrash, purgeJob, restoreJob, getJobs, getJobsPage, getVoices, setVoiceFavorite, retryJob, setFavorite, splitVoice, createMusic } from "../api";
import ConfirmDialog from "../components/ConfirmDialog";
import CopyTextButton from "../components/CopyTextButton";
import DownloadDialog from "../components/DownloadDialog";
import ShareDialog from "../components/ShareDialog";
import MoreMenu, { MenuItem } from "../components/MoreMenu";
import { fmtBytes, storageLevel } from "../components/StorageMeter";
import VoiceBar, { VoiceOption } from "../components/VoiceBar";
import Drawer, { useDrawer } from "../components/Drawer";
import EffectsPanel from "../components/EffectsPanel";
import ConversationEditor, { ScriptDraft, draftFromJob, loadScript, saveScript } from "../components/ConversationEditor";
import { GenRing, GenWave } from "../components/GenProgress";
import MusicEditor, { MODEL_NAMES, MusicForm, currentSettings, describeSong, loadMusicForm, musicKey, musicReady, musicRequest, saveMusicForm } from "../components/MusicEditor";
import LanguagePicker from "../components/LanguagePicker";
import TonePicker from "../components/TonePicker";
import { Avatar, AvatarStack, Icon, IconName, SUBMIT_KEYS, Wave, fmtDuration, speakerColors, speakersOf } from "../ui";
import { useAudioPlayer } from "../useAudioPlayer";
import { usePoll } from "../usePoll";
import { reloadStorage, useStorage } from "../storageStore";

// A song shows what speech would show as its text: the style it was made from.
const shownText = (j: Job) => (j.kind === "music" ? j.instruct ?? "" : j.text);
function meta(j: Job): string {
  switch (j.state) {
    case "done": {
      const first = j.kind === "music" ? MODEL_NAMES[currentSettings(j.params ?? {}).model] : j.language.slice(0, 2).toUpperCase();
      // A song's size is left out to give its description room.
      return `${first} · ${fmtDuration(j.duration_seconds)}${j.size_bytes && j.kind !== "music" ? ` · ${fmtBytes(j.size_bytes)}` : ""}`;
    }
    case "running": return j.progress.total ? `Generating ${j.progress.done}/${j.progress.total}` : "Generating";
    case "queued": return "Waiting";
    case "failed": return "Failed";
    default: return "Cancelled";
  }
}

// How long a trashed job has left before the server removes it for good.
export function trashMeta(deletedAt: string, days: number | undefined, now = Date.now()): string {
  if (!days) return "In Trash";
  const left = Math.ceil((Date.parse(deletedAt) + days * 86_400_000 - now) / 86_400_000);
  return left > 1 ? `${left} days left` : "Removed soon";
}

const DRAFT_KEY = "tts.draft";
interface Draft { voice: string; language: string; instruct: string; text: string; mode: "single" | "conversation" | "music" }
function loadDraft(): Partial<Draft> {
  try { return JSON.parse(localStorage.getItem(DRAFT_KEY) ?? "{}") ?? {}; } catch { return {}; }
}
// What each editor held when it was last loaded from a job or generated. Anything else typed there is unsaved.
const SAVED_KEY = "tts.saved";
type Saved = Partial<Record<Draft["mode"], string>>;
function loadSaved(): Saved {
  try { return JSON.parse(localStorage.getItem(SAVED_KEY) ?? "{}") ?? {}; } catch { return {}; }
}
// Empty when there are no words to lose.
const singleKey = (voice: string, instruct: string, text: string) => (text.trim() ? JSON.stringify([voice, instruct, text]) : "");
const scriptKey = (d: ScriptDraft) => (d.lines.some((l) => l.text.trim()) ? JSON.stringify(d.lines.map((l) => [l.voice, l.text, l.tone])) : "");
interface Replaced extends Draft { kind: Draft["mode"]; script: ScriptDraft; music: MusicForm; loadedId: string | null }
const OPEN_KEY = "tts.editorOpen";
function loadOpen(): boolean {
  try { return localStorage.getItem(OPEN_KEY) === "true"; } catch { return false; }
}

function useIsPhone(): boolean {
  const q = "(max-width: 700px)";
  const [m, setM] = useState(() => typeof window.matchMedia === "function" && window.matchMedia(q).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return m;
}

const PAGE_SIZES = [10, 25, 50];
const PAGE_SIZE_KEY = "tts.pageSize";
function loadPageSize(): number {
  try { const n = Number(localStorage.getItem(PAGE_SIZE_KEY)); return PAGE_SIZES.includes(n) ? n : PAGE_SIZES[0]; } catch { return PAGE_SIZES[0]; }
}

const FILTERS = [
  { id: "all", label: "All" },
  { id: "active", label: "Active" },
  { id: "done", label: "Done" },
  { id: "favorites", label: "★ Favorites" },
  { id: "trash", label: "Trash" },
] as const;
type Filter = (typeof FILTERS)[number]["id"];
type JobMenuItem = {
  label: string;
  iconName: IconName;
  onSelect: () => void;
  danger?: boolean;
  inline?: { label?: string; title?: string; className?: string; pressed?: boolean; text?: string; iconSize?: number };
};
const asMenuItems = (items: JobMenuItem[]): MenuItem[] =>
  items.map((it) => ({ label: it.label, icon: <Icon name={it.iconName} />, onSelect: it.onSelect, danger: it.danger }));

export default function Studio({ config, isAdmin, initialVoice }: { config: AppConfig; isAdmin: boolean; initialVoice: string | null }) {
  const [voices, setVoices] = useState<Voices | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [activeJobs, setActiveJobs] = useState<Job[]>([]);   // every queued or running job, whatever page is shown
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(loadPageSize);
  const [total, setTotal] = useState(0);
  const [loadedKey, setLoadedKey] = useState("");   // which list (filter, search, page) the rows on screen belong to
  const storage = useStorage();
  const [all, setAll] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pickedId, setPickedId] = useState<string | null>(null);   // a clicked row with no audio: highlighted, but not for effects
  const select = (id: string) => { setSelectedId(id); setPickedId(null); };
  const [loadedId, setLoadedId] = useState<string | null>(null);   // the job the editor was filled from
  const [saved, setSaved] = useState(loadSaved);
  useEffect(() => { try { localStorage.setItem(SAVED_KEY, JSON.stringify(saved)); } catch { /* storage unavailable */ } }, [saved]);
  const [replaced, setReplaced] = useState<Replaced | null>(null);   // the unsaved draft a click took the place of
  const [filter, setFilter] = useState<Filter>("all");
  const [pendingDelete, setPendingDelete] = useState<Job | null>(null);
  const [pendingPurge, setPendingPurge] = useState<Job | "all" | null>(null);
  const phone = useIsPhone();   // on a phone the row actions collapse into a "more" menu
  const drawer = useDrawer("tts.fxHidden");
  const openFx = (id: string) => { select(id); drawer.show(); };
  const [sharing, setSharing] = useState<Job | null>(null);
  const [downloading, setDownloading] = useState<Job | null>(null);
  const [liveFx, setLiveFx] = useState<{ id: string | null; fx: Effects }>({ id: null, fx: NEUTRAL_EFFECTS });   // the sliders, for the clip they are set on

  const [draft] = useState(loadDraft);   // what was typed before the page was left
  const [voice, setVoice] = useState(initialVoice ?? draft.voice ?? "");   // "preset:aiden" or "clone:<id>"
  const imageFor = (id: string) => voices?.clones.find((c) => c.id === id)?.image_url ?? voices?.library?.find((c) => c.id === id)?.image_url ?? null;
  const [language, setLanguage] = useState(draft.language ?? "English");
  const [instruct, setInstruct] = useState(draft.instruct ?? "");
  const [text, setText] = useState(draft.text ?? "");
  const textRef = useRef<HTMLTextAreaElement>(null);
  const [open, setOpen] = useState(() => !!initialVoice || loadOpen());
  useEffect(() => { try { localStorage.setItem(OPEN_KEY, String(open)); } catch { /* storage unavailable */ } }, [open]);
  const editorRef = useRef<HTMLDivElement>(null);
  const fold = useCallback(() => {
    setOpen(false);
    const el = textRef.current;
    if (el) { el.blur(); el.scrollTop = 0; }   // so the next click opens it again, and the bar shows the first line
  }, []);
  function expand() { setOpen(true); textRef.current?.focus(); }
  // Only Escape and the button minimize it. Escape also works with nothing focused, but not from a dialog or another field.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      const target = e.target as Element;
      if (e.key !== "Escape" || document.querySelector(".vsheet, [aria-modal=true], [role=menu]")) return;
      if (target === document.body || target.id === "main" || editorRef.current?.contains(target)) fold();
    };
    document.addEventListener("keydown", onKey, true);   // before a dialog or the voice list closes itself
    return () => document.removeEventListener("keydown", onKey, true);
  }, [open, fold]);
  const [chosenMode, setMode] = useState<Draft["mode"]>(initialVoice ? "single" : draft.mode ?? "single");   // "Use in Studio" means one voice
  const mode = chosenMode === "music" && !config.music ? "single" : chosenMode;   // a remembered tab this account may no longer use
  const [music, setMusic] = useState(loadMusicForm);
  useEffect(() => saveMusicForm(music), [music]);
  const [script, setScript] = useState<ScriptDraft>(loadScript);
  useEffect(() => saveScript(script), [script]);
  const [query, setQuery] = useState("");
  const [needle, setNeedle] = useState("");   // the search as the server is asked for it, after a short pause in typing
  useEffect(() => { const t = setTimeout(() => setNeedle(query.trim()), 250); return () => clearTimeout(t); }, [query]);
  useEffect(() => { setPage(0); }, [filter, needle, all]);
  useEffect(() => {
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ voice, language, instruct, text, mode })); } catch { /* storage unavailable */ }
  }, [voice, language, instruct, text, mode]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const player = useAudioPlayer();

  const listKey = `${all}|${filter}|${needle}|${page}|${pageSize}`;
  const listKeyRef = useRef(listKey);
  listKeyRef.current = listKey;
  const loading = loadedKey !== listKey;   // the list is being switched, as opposed to the quiet refresh every few seconds
  const loadJobs = useCallback(async () => {
    const key = `${all}|${filter}|${needle}|${page}|${pageSize}`;
    const state = filter === "favorites" ? "all" : filter;
    const [{ rows, total }, active] = await Promise.all([
      getJobsPage({ limit: pageSize, offset: page * pageSize, all, favorite: filter === "favorites", state, q: needle }),
      all ? Promise.resolve([]) : getJobs({ limit: 50, state: "active" }),
    ]);
    if (key !== listKeyRef.current) return;   // the filter changed while this was loading; its rows are not wanted
    if (rows.length === 0 && page > 0) { setPage(Math.max(0, Math.ceil(total / pageSize) - 1)); return; }   // the last page emptied out
    setTotal(total); setJobs(rows); setActiveJobs(active); setLoadedKey(key);
  }, [all, filter, needle, page, pageSize]);
  usePoll(loadJobs, 5000);
  // After something you did, the storage figure may have moved as well as the list.
  const refresh = useCallback(async () => { void reloadStorage(); await loadJobs(); }, [loadJobs]);
  // The sidebar asks for it every so often; ask sooner when a job starts, finishes or leaves the list.
  const ids = (rows: Job[]) => rows.map((j) => j.id).join();
  const jobIds = loadedKey ? `${ids(activeJobs)}|${ids(jobs.filter((j) => j.state === "done"))}` : null;
  useEffect(() => { if (jobIds !== null) void reloadStorage(); }, [jobIds]);
  // usePoll only ticks on its timer, so a new filter, search or page would wait up to 5s; fetch it straight away.
  const firstFetch = useRef(true);
  useEffect(() => {
    if (firstFetch.current) { firstFetch.current = false; return; }   // usePoll already fetches on mount
    refresh().catch((e) => setError((e as Error).message));
  }, [refresh]);
  usePoll(async () => { const v = await getVoices(); setVoices(v); setVoice((cur) => cur || `preset:${v.presets[0]?.id ?? ""}`); }, 30000);

  const [kind, voiceId] = splitVoice(voice);
  const isPreset = kind === "preset";
  async function favoriteVoice(value: string, favorite: boolean) {
    const mark = (on: boolean) => setVoices((v) => v && { ...v, favorites: [...(v.favorites ?? []).filter((f) => f !== value), ...(on ? [value] : [])] });
    mark(favorite);   // shown at once, and put back if the server says no
    try { await setVoiceFavorite(value, favorite); } catch (e) { mark(!favorite); setError((e as Error).message); }
  }
  const voiceOptions: VoiceOption[] = [
    ...(voices?.clones.map((c) => ({ value: `clone:${c.id}`, name: c.name, group: "My voices", note: "Clone", image: c.image_url })) ?? []),
    ...(voices?.library?.map((c) => ({ value: `clone:${c.id}`, name: c.name, group: "Shared with you", note: `by ${c.owner}`, image: c.image_url })) ?? []),
    ...(voices?.presets.map((p) => ({ value: `preset:${p.id}`, name: p.name, group: "Presets" })) ?? []),
  ].map((o) => ({ ...o, favorite: voices?.favorites?.includes(o.value) }));
  const pageCount = Math.ceil(total / pageSize);
  // The loading rows take the height of the list they replace, so the pager doesn't jump while a page loads.
  // A short page is left short: padding it to a full one left a large empty box at 25 or 50 per page.
  const listRef = useRef<HTMLDivElement>(null);
  const [lastH, setLastH] = useState(0);
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!loading && el) setLastH(el.offsetHeight);
  }, [loading, jobs, phone]);
  const listHead = useRef<HTMLDivElement>(null);
  function goToPage(n: number) {
    setPage(n);
    if (phone) listHead.current?.scrollIntoView({ block: "start", behavior: "smooth" });   // the list is long on a phone; start the new page at its top
  }
  function changePageSize(n: number) {
    setPage(Math.floor((page * pageSize) / n));   // stay where the first audio on screen is
    setPageSize(n);
    try { localStorage.setItem(PAGE_SIZE_KEY, String(n)); } catch { /* storage unavailable */ }
  }
  const atLimit = activeJobs.length >= config.max_queued_per_user;
  const storageFull = !all && storageLevel(storage) === "full";
  const canGenerate = !busy && !!text.trim() && !!voiceId && !atLimit && !storageFull;
  const inTrash = filter === "trash";
  const usable = jobs.filter((j) => j.state === "done" && !j.deleted_at && j.kind !== "music");   // no effects on trashed audio or songs
  const selected = usable.find((j) => j.id === selectedId) ?? usable[0] ?? null;
  const highlightedId = jobs.some((j) => j.id === pickedId) ? pickedId : selected?.id;
  const editorKey = (m: Draft["mode"]) => (m === "single" ? singleKey(voice, instruct, text) : m === "music" ? musicKey(music) : scriptKey(script));
  // Offered only while what was loaded is untouched, so that Undo never throws away newer typing.
  const canUndo = !!replaced && editorKey(replaced.kind) === saved[replaced.kind];
  const onFxChange = useCallback((fx: Effects) => setLiveFx({ id: selected?.id ?? null, fx }), [selected?.id]);

  function markGenerated(kind: Draft["mode"], key: string) {
    setSaved((s) => ({ ...s, [kind]: key }));
    setLoadedId(null); setReplaced(null);
  }
  async function generate() {
    if (!canGenerate) return;
    setBusy(true); setError("");
    const sent = singleKey(voice, instruct, text);
    try {
      await createJob({ kind, voice: voiceId, text, language, ...(isPreset && instruct.trim() ? { instruct: instruct.trim() } : {}) });
      markGenerated("single", sent);
      await refresh();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function generateConversation(lines: Parameters<typeof createConversation>[0]["lines"]) {
    setBusy(true); setError("");
    const sent = scriptKey(script);
    try {
      await createConversation({ kind: "conversation", language, gap_seconds: script.gap, lines });
      markGenerated("conversation", sent);
      await refresh();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function generateMusic() {
    if (!config.music || busy || atLimit || storageFull || !musicReady(music)) return;
    setBusy(true); setError("");
    const sent = musicKey(music);
    try {
      await createMusic(musicRequest(music, config.music));
      markGenerated("music", sent);
      await refresh();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  function clearText() { setText(""); setInstruct(""); textRef.current?.focus(); }
  const canClear = !!text || (isPreset && !!instruct);
  const onKey = (e: KeyboardEvent) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); generate(); } };
  function loadJob(j: Job) {
    if (j.state === "done") select(j.id); else setPickedId(j.id);
    if (j.kind === "music" && !config.music) return;   // an old song of an account that may no longer make them
    const kind: Draft["mode"] = j.kind === "conversation" || j.kind === "music" ? j.kind : "single";
    const current = editorKey(kind);
    setMode(kind);
    if (j.id === loadedId && current) return;   // already in the editor; keep what was changed since
    if (current && current !== saved[kind]) setReplaced({ kind, voice, language, instruct, text, mode, script, music, loadedId });
    else if (!canUndo) setReplaced(null);
    setLoadedId(j.id);
    if (kind !== "music") setLanguage(j.language);
    if (kind === "music") {
      const p = j.params!;
      const next: MusicForm = { style: j.instruct ?? "", lyrics: j.text, duration: p.duration, instrumental: p.instrumental, seed: String(p.seed), ...currentSettings(p) };
      setMusic(next);
      setSaved((s) => ({ ...s, music: musicKey(next) }));
    } else if (kind === "conversation") {
      const next = draftFromJob(j);
      setScript(next);
      setSaved((s) => ({ ...s, conversation: scriptKey(next) }));
    } else {
      const next = `${j.kind}:${j.voice}`;
      setVoice(next); setInstruct(j.instruct ?? ""); setText(j.text);
      setSaved((s) => ({ ...s, single: singleKey(next, j.instruct ?? "", j.text) }));
      if (textRef.current) textRef.current.scrollTop = 0;
    }
  }
  function undoReplace() {
    if (!replaced) return;
    if (replaced.kind === "single") { setVoice(replaced.voice); setInstruct(replaced.instruct); setText(replaced.text); }
    else if (replaced.kind === "music") setMusic(replaced.music);
    else setScript(replaced.script);
    setLanguage(replaced.language); setMode(replaced.mode); setLoadedId(replaced.loadedId); setReplaced(null);
  }
  async function act(fn: () => Promise<unknown>) {
    try { await fn(); await refresh(); } catch (e) { setError((e as Error).message); }
  }
  function rowItems(j: Job): JobMenuItem[] {
    if (j.deleted_at) {
      return [
        { label: "Restore", iconName: "retry", onSelect: () => act(() => restoreJob(j.id)),
          inline: { label: `Restore ${j.voice_label}`, className: "icon-btn", title: "Restore" } },
        { label: "Delete forever", iconName: "trash", danger: true, onSelect: () => setPendingPurge(j) },
      ];
    }
    const active = j.state === "queued" || j.state === "running";
    const items: JobMenuItem[] = [];
    if (j.state === "done") {
      items.push(
        { label: j.favorite ? "Unfavorite" : "Favorite", iconName: "star", onSelect: () => act(() => setFavorite(j.id, !j.favorite)),
          inline: { label: `${j.favorite ? "Unfavorite" : "Favorite"} ${j.voice_label}`, pressed: !!j.favorite,
            className: `icon-btn${j.favorite ? " fav" : ""}`, title: j.favorite ? "Remove from favorites" : "Add to favorites" } },
        ...(j.kind === "music" ? [] : [{ label: "Effects", iconName: "sliders" as const, onSelect: () => openFx(j.id) }]),
        { label: "Share", iconName: "link", onSelect: () => setSharing(j),
          inline: { label: `Share ${j.voice_label}`, className: `icon-btn${j.shares ? " shared" : ""}`,
            title: j.shares ? `${j.shares} active ${j.shares === 1 ? "link" : "links"}` : "Share" } },
      );
    }
    if (j.state === "done" && j.audio_url) {
      items.push({ label: "Download", iconName: "download", onSelect: () => setDownloading(j),
        inline: { className: "icon-btn", title: "Download" } });
    }
    if (j.state === "failed" || j.state === "cancelled") {
      items.push({ label: "Retry", iconName: "retry", onSelect: () => act(() => retryJob(j.id)),
        inline: { className: "btn small", title: "Run this again", text: "Retry", iconSize: 14 } });
    }
    items.push({ label: active ? "Cancel" : "Delete", iconName: active ? "x" : "trash", danger: true,
      onSelect: () => (active ? act(() => cancelJob(j.id)) : setPendingDelete(j)) });
    return items;
  }

  return (
    <div className="studio">
      <section className="center">
        <header className="pagehead">
          <div><h1>Studio</h1><p className="muted">{mode === "music" ? "Describe a style, add lyrics or leave it instrumental." : "Turn text into natural speech with one voice, or write a conversation between several."}</p></div>
          <div className="seg" role="group" aria-label="Mode">
            <button aria-pressed={mode === "single"} onClick={() => setMode("single")}>Single voice</button>
            <button aria-pressed={mode === "conversation"} onClick={() => setMode("conversation")}>Conversation</button>
            {config.music && <button aria-pressed={mode === "music"} onClick={() => setMode("music")}>Music</button>}
          </div>
        </header>
        {mode === "music" && config.music ? (
          <MusicEditor limits={config.music} form={music} onChange={setMusic} canSubmit={!busy && !atLimit && !storageFull} onGenerate={generateMusic}
            slots={all ? null : `${activeJobs.length} of ${config.max_queued_per_user} job slots used`} />
        ) : mode === "conversation" ? (
          <ConversationEditor config={config} draft={script} onChange={setScript} options={voiceOptions} onFavorite={favoriteVoice} ready={!!voices}
            language={language} onLanguage={setLanguage} canSubmit={!busy && !atLimit && !storageFull} onGenerate={generateConversation}
            slots={all ? null : `${activeJobs.length} of ${config.max_queued_per_user} job slots used`} />
        ) : (
        <div ref={editorRef} className={`editor single${open ? "" : " folded"}`}>
          <div className="voicebar">
            <VoiceBar value={voice} onChange={setVoice} options={voiceOptions} onFavorite={favoriteVoice} compact={!open} />
            {open && (
              <button type="button" className="textbtn fold-btn" onClick={fold}>
                <Icon name="minimize" size={14} />Minimize<kbd className="mono" aria-hidden="true">Esc</kbd>
              </button>
            )}
          </div>
          <textarea ref={textRef} className="main" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey}
            onFocus={() => setOpen(true)} onClick={() => setOpen(true)} aria-expanded={open}
            placeholder={phone && !open ? "Type or paste…" : "Type or paste what you want to hear…"} maxLength={config.max_text_chars} rows={open ? 5 : 1} aria-label="Text" />
          {!open && (
            <button type="button" className="go-round" aria-label="Generate speech" title="Generate speech" disabled={!canGenerate} onClick={generate}>
              <Icon name="wand" size={20} />
            </button>
          )}
          {!open && <button type="button" className="icon-btn expand-btn" aria-label="Expand" title="Expand" onClick={expand}><Icon name="expand" /></button>}
          <div className="toolbar">
            <LanguagePicker value={language} options={config.languages} onChange={setLanguage} />
            {isPreset && (
              <div className="chip grow tonefield">
                <Icon name="spark" size={15} />
                <input value={instruct} onChange={(e) => setInstruct(e.target.value)} placeholder="Tone, e.g. angry, or calm and warm (optional)" aria-label="Tone" />
                <TonePicker value={instruct} onChange={setInstruct} />
              </div>
            )}
            <button className={`btn small clear${canClear ? " show" : ""}`} onClick={clearText} disabled={!canClear} aria-hidden={!canClear} aria-label="Clear text">
              <Icon name="x" size={14} />Clear
            </button>
            <span className="spacer" />
            {!all && <span className="slots mono small" title="Jobs you can have waiting at once">{activeJobs.length} of {config.max_queued_per_user} job slots used</span>}
            <span className="counter mono">{text.length.toLocaleString()} / {config.max_text_chars.toLocaleString()}</span>
            <button className="btn primary" disabled={!canGenerate} onClick={generate}>
              Generate<kbd className="mono" aria-hidden="true">{SUBMIT_KEYS}</kbd>
            </button>
          </div>
        </div>
        )}
        {canUndo && <p className="muted small" role="status">Draft replaced · <button type="button" className="textbtn" onClick={undoReplace}>Undo</button></p>}
        {atLimit && <p className="muted">You have {config.max_queued_per_user} jobs waiting; wait for one to finish.</p>}
        {storageFull && <p className="muted">Your storage is full. Delete some audio and empty the Trash to make room.</p>}
        {(error || player.error) && <p className="error" role="alert">{error || player.error}</p>}

        <div className="section-head" ref={listHead}>
          <div className="seg" role="group" aria-label="Filter jobs">
            {FILTERS.map((f) => (
              <button key={f.id} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>{f.label}</button>
            ))}
          </div>
          <input className="search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search…" aria-label="Search jobs" />
          <span className="spacer" />
          {isAdmin && <label className="inline"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Everyone's jobs</label>}
          <span className="mono small">{total} {total === 1 ? "job" : "jobs"}</span>
        </div>
        {inTrash && (
          <div className="trash-note">
            <p className="muted small">{config.trash_retention_days ? `Deleted audio is removed for good after ${config.trash_retention_days} days.` : "Deleted audio stays here until you empty the Trash."} It still counts toward your storage.</p>
            {!all && total > 0 && <button type="button" className="btn small" onClick={() => setPendingPurge("all")}><Icon name="trash" size={14} />Empty Trash</button>}
          </div>
        )}
        {loading ? <div className="list" role="status" aria-label="Loading jobs" style={{ minHeight: pageCount > 1 ? lastH : undefined }}>{[0, 1, 2, 3].map((i) => <div key={i} className="job skel" aria-hidden="true"><i className="sk-dot" /><i className="sk-bar" style={{ width: 90 }} /><i className="sk-bar grow" /><i className="sk-bar" style={{ width: 60 }} /></div>)}</div>
          : jobs.length === 0 && filter === "all" && !needle ? <p className="empty">Nothing yet. Your generated audio will show up here.</p>
          : jobs.length === 0 && inTrash && !needle ? <p className="empty">Trash is empty.</p>
          : jobs.length === 0 ? <p className="empty">No jobs match{needle ? " your search" : " this filter"}.</p> : (
          <div className="list" ref={listRef}>
            {jobs.map((j) => {
              const items = rowItems(j);
              return (
                <div key={j.id} className={`job ${j.state} ${j.kind === "music" ? "song" : ""} ${highlightedId === j.id ? "selected" : ""}`}>
                  {j.state === "done" && j.audio_url ? (
                    <button className="play" aria-label={`${player.playing === j.id ? "Pause" : "Play"} ${j.voice_label}`}
                      onClick={() => player.toggle(j.id, j.audio_url!)}><Icon name={player.playing === j.id ? "pause" : "play"} size={12} /></button>
                  ) : j.state === "running" ? <GenRing done={j.progress.done} total={j.progress.total} />
                    : <span className="lead-icon" aria-hidden="true"><Icon name={j.state === "queued" ? "clock" : "x"} size={15} /></span>}
                  <span className="who">{j.kind === "music"
                    ? <span role="img" aria-label="Music" title="Music"><Icon name="music" size={18} /></span>
                    : <>{j.lines
                    ? <AvatarStack speakers={speakersOf(j.lines, imageFor)} />
                    : <Avatar name={j.voice_label} src={j.kind === "clone" ? imageFor(j.voice) : null} />}<span className="ellip">{j.voice_label}</span></>}</span>
                  {j.deleted_at ? <span className="excerpt" title={shownText(j)}>{j.state === "failed" ? j.error : shownText(j)}</span>
                    : <button type="button" className="excerpt" title={j.kind === "music" && j.params ? `${shownText(j)}\n${describeSong(j.params)}` : j.text} aria-pressed={highlightedId === j.id} onClick={() => loadJob(j)}>{j.state === "failed" ? j.error : shownText(j)}</button>}
                  <CopyTextButton className="copy-text" text={j.text || shownText(j)} label={`Copy text of ${j.voice_label}`} onFail={setError} />
                  {j.state === "running" && <GenWave id={j.id} done={j.progress.done} total={j.progress.total} />}
                  {j.state === "done" && !j.deleted_at && <Wave seed={j.id} peaks={j.peaks} play={j.audio_url ? { player, id: j.id, path: j.audio_url } : undefined} count={22} amp={9} colors={j.lines && speakerColors(j.lines, 22)} />}
                  <span className={`meta mono ${j.state}`}>{j.deleted_at ? trashMeta(j.deleted_at, config.trash_retention_days) : meta(j)}{all ? ` · ${j.owner}` : ""}</span>
                  {phone ? <MoreMenu label={`More actions for ${j.voice_label}`} items={asMenuItems(items)} /> : <span className="acts">
                    {items.filter((it) => it.inline).map((it) => {
                      const inline = it.inline!;
                      return (
                        <button key={it.label} type="button" className={inline.className} aria-label={inline.label ?? it.label}
                          aria-pressed={inline.pressed} title={inline.title ?? inline.label ?? it.label} onClick={it.onSelect}>
                          <Icon name={it.iconName} size={inline.iconSize} />{inline.text}
                        </button>
                      );
                    })}
                    <MoreMenu label={`More actions for ${j.voice_label}`} items={asMenuItems(items.filter((it) => !it.inline))} />
                  </span>}
                </div>
              );
            })}
          </div>
        )}
        {total > PAGE_SIZES[0] && (   // with fewer than the smallest page there is nothing to page or to choose
          <div className="pager">
            <span className="pager-range mono small">{page * pageSize + 1}–{Math.min(total, (page + 1) * pageSize)} of {total}</span>
            {pageCount > 1 && (
              <nav className="pager-nav" aria-label="Pages">
                <button className="btn" disabled={page === 0} aria-label="Previous page" onClick={() => goToPage(page - 1)}>←</button>
                <select className="mono small" value={page} aria-label="Page" onChange={(e) => goToPage(Number(e.target.value))}>
                  {Array.from({ length: pageCount }, (_, n) => <option key={n} value={n}>Page {n + 1} of {pageCount}</option>)}
                </select>
                <button className="btn" disabled={page >= pageCount - 1} aria-label="Next page" onClick={() => goToPage(page + 1)}>→</button>
              </nav>
            )}
            <label className="pager-size mono small">Per page
              <select className="mono small" value={pageSize} onChange={(e) => changePageSize(Number(e.target.value))}>
                {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
          </div>
        )}
      </section>

      <Drawer drawer={drawer} label="Effects">
        <EffectsPanel key={selected?.id ?? "none"} job={selected} imageFor={imageFor} onClose={drawer.hide} onChange={onFxChange} onSaved={(clip) => { select(clip.id); void refresh(); }} />
      </Drawer>
      {pendingDelete && (
        <ConfirmDialog title="Move to Trash?" confirmLabel="Move to Trash" onCancel={() => setPendingDelete(null)}
          onConfirm={() => { const id = pendingDelete.id; setPendingDelete(null); act(() => deleteJob(id)); }}>
          {pendingDelete.state === "done" ? pendingDelete.kind === "music" ? `The song “${shownText(pendingDelete)}”` : `“${pendingDelete.text}” by ${pendingDelete.voice_label}` : `This ${pendingDelete.state} generation`} will move to the Trash, where you can restore it{config.trash_retention_days ? ` for ${config.trash_retention_days} days` : ""}.
        </ConfirmDialog>
      )}
      {pendingPurge && (
        <ConfirmDialog title={pendingPurge === "all" ? "Empty the Trash?" : "Delete forever?"} confirmLabel={pendingPurge === "all" ? "Empty Trash" : "Delete forever"}
          onCancel={() => setPendingPurge(null)}
          onConfirm={() => { const p = pendingPurge; setPendingPurge(null); act(() => (p === "all" ? emptyTrash() : purgeJob(p.id))); }}>
          {pendingPurge === "all" ? "Everything in your Trash will be permanently removed." : "This generation and its share links will be permanently removed."}
        </ConfirmDialog>
      )}
      {downloading && (
        <DownloadDialog job={downloading.kind === "music" ? { ...downloading, voice_label: "Music", text: shownText(downloading) } : downloading} onCancel={() => setDownloading(null)}
          onPick={(format) => {
            const j = downloading; setDownloading(null);
            const base = `${j.kind === "music" ? "song" : j.voice_label}-${j.id.slice(0, 6)}`;
            act(() => format === "mp3" ? downloadAudio(`${j.audio_url!}?format=mp3`, `${base}.mp3`) : downloadAudio(j.audio_url!, `${base}.wav`));
          }} />
      )}
      {sharing && (
        <ShareDialog job={sharing.kind === "music" ? { ...sharing, text: shownText(sharing) } : sharing} player={player} imageFor={imageFor} fx={liveFx.id === sharing.id ? liveFx.fx : NEUTRAL_EFFECTS}
          onClose={() => setSharing(null)} onChanged={() => void refresh()} />
      )}
    </div>
  );
}
