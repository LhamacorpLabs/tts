import { KeyboardEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AppConfig, Effects, Job, NEUTRAL_EFFECTS, Voices, cancelJob, createConversation, createJob, deleteJob, downloadAudio, getJobs, getJobsPage, getVoices, setVoiceFavorite, retryJob, setFavorite } from "../api";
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
import { Avatar, AvatarStack, Icon, Wave, fmtDuration, speakerColors, speakersOf } from "../ui";
import { useAudioPlayer } from "../useAudioPlayer";
import { usePoll } from "../usePoll";
import { reloadStorage, useStorage } from "../storageStore";

function meta(j: Job): string {
  switch (j.state) {
    case "done": return `${j.language.slice(0, 2).toUpperCase()} · ${fmtDuration(j.duration_seconds)}${j.size_bytes ? ` · ${fmtBytes(j.size_bytes)}` : ""}`;
    case "running": return j.progress.total ? `Generating ${j.progress.done}/${j.progress.total}` : "Generating";
    case "queued": return "Waiting";
    case "failed": return "Failed";
    default: return "Cancelled";
  }
}

const DRAFT_KEY = "tts.draft";
interface Draft { voice: string; language: string; instruct: string; text: string; mode: "single" | "conversation" }
function loadDraft(): Partial<Draft> {
  try { return JSON.parse(localStorage.getItem(DRAFT_KEY) ?? "{}") ?? {}; } catch { return {}; }
}
const OPEN_KEY = "tts.editorOpen";
function loadOpen(): boolean {
  try { return localStorage.getItem(OPEN_KEY) === "true"; } catch { return false; }
}
const isMac = typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);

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

export default function Studio({ config, isAdmin, initialVoice }: { config: AppConfig; isAdmin: boolean; initialVoice: string | null }) {
  const [voices, setVoices] = useState<Voices | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);        // the current page of the list
  const [activeJobs, setActiveJobs] = useState<Job[]>([]);   // every queued or running job, whatever page is shown
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(loadPageSize);   // audios per page, remembered on this browser
  const [total, setTotal] = useState(0);   // jobs matching the filter, over all pages
  const [loadedKey, setLoadedKey] = useState("");   // which list (filter, search, page) the rows on screen belong to
  const storage = useStorage();
  const [all, setAll] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "active" | "done" | "favorites">("all");
  const [pendingDelete, setPendingDelete] = useState<Job | null>(null);
  const phone = useIsPhone();   // on a phone the row actions collapse into a "more" menu
  const drawer = useDrawer("tts.fxHidden");   // the effects panel: a drawer on a wide screen, a sheet on a narrow one
  const openFx = (id: string) => { setSelectedId(id); drawer.show(); };
  const [sharing, setSharing] = useState<Job | null>(null);
  const [downloading, setDownloading] = useState<Job | null>(null);   // the job whose download format is being chosen
  const [liveFx, setLiveFx] = useState<{ id: string | null; fx: Effects }>({ id: null, fx: NEUTRAL_EFFECTS });   // the sliders, for the clip they are set on

  const [draft] = useState(loadDraft);   // what was typed before the page was left
  const [voice, setVoice] = useState(initialVoice ?? draft.voice ?? "");   // "preset:aiden" or "clone:<id>"
  const imageFor = (id: string) => voices?.clones.find((c) => c.id === id)?.image_url ?? voices?.library?.find((c) => c.id === id)?.image_url ?? null;
  const [language, setLanguage] = useState(draft.language ?? "English");
  const [instruct, setInstruct] = useState(draft.instruct ?? "");
  const [text, setText] = useState(draft.text ?? "");
  const textRef = useRef<HTMLTextAreaElement>(null);
  // The single-voice editor is either open or minimized into a slim bar, as it was last left on this browser.
  // "Use in Studio" lands on it open, to be written in.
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
  const conversations = !!config.conversation_enabled;   // behind a toggle: the server says who has it, and enforces it
  const [chosenMode, setMode] = useState<Draft["mode"]>(initialVoice ? "single" : draft.mode ?? "single");   // "Use in Studio" means one voice
  const mode = conversations ? chosenMode : "single";
  const [script, setScript] = useState<ScriptDraft>(loadScript);
  useEffect(() => saveScript(script), [script]);
  const [query, setQuery] = useState("");
  const [needle, setNeedle] = useState("");   // the search as the server is asked for it, after a short pause in typing
  useEffect(() => { const t = setTimeout(() => setNeedle(query.trim()), 250); return () => clearTimeout(t); }, [query]);
  useEffect(() => { setPage(0); }, [filter, needle, all]);
  useEffect(() => {
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ voice, language, instruct, text, mode: chosenMode })); } catch { /* storage unavailable */ }
  }, [voice, language, instruct, text, chosenMode]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const player = useAudioPlayer();

  const listKey = `${all}|${filter}|${needle}|${page}|${pageSize}`;
  const listKeyRef = useRef(listKey);
  listKeyRef.current = listKey;
  const loading = loadedKey !== listKey;   // the list is being switched, as opposed to the quiet refresh every few seconds
  const loadJobs = useCallback(async () => {
    const key = `${all}|${filter}|${needle}|${page}|${pageSize}`;
    const state = filter === "active" || filter === "done" ? filter : "all";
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

  const [kind, voiceId] = voice.split(/:(.*)/s) as [string, string];
  const isPreset = kind === "preset";
  const voiceName = isPreset ? voiceId : (voices?.clones.find((c) => c.id === voiceId) ?? voices?.library?.find((c) => c.id === voiceId))?.name ?? "";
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
  // The pager sits under the list, so a short last page would pull it up. Reserve room for the rows it lacks, as tall as
  // the ones it has (rows differ in height, so a full page is never used as the yardstick). The loading rows take the height
  // of the list they replace, so nothing jumps while a page loads.
  const listRef = useRef<HTMLDivElement>(null);
  const [reserve, setReserve] = useState(0);
  const [lastH, setLastH] = useState(0);
  useLayoutEffect(() => {
    const el = listRef.current;
    if (loading || !el) return;
    const rows = [...el.children] as HTMLElement[];
    const content = rows.reduce((sum, r) => sum + r.offsetHeight, 0);
    setReserve(pageCount > 1 && rows.length > 0 && rows.length < pageSize ? Math.round((content / rows.length) * pageSize) : 0);
    setLastH(el.offsetHeight);
  }, [loading, jobs, pageCount, pageSize, phone]);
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
  const shownJobs = jobs;
  const storageFull = !all && storageLevel(storage) === "full";
  const canGenerate = !busy && !!text.trim() && !!voiceId && !atLimit && !storageFull;
  const selected = jobs.find((j) => j.id === selectedId && j.state === "done") ?? jobs.find((j) => j.state === "done") ?? null;
  const onFxChange = useCallback((fx: Effects) => setLiveFx({ id: selected?.id ?? null, fx }), [selected?.id]);

  async function generate() {
    if (!canGenerate) return;
    setBusy(true); setError("");
    try {
      await createJob({ kind, voice: voiceId, text, language, ...(isPreset && instruct.trim() ? { instruct: instruct.trim() } : {}) });
      await refresh();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function generateConversation(lines: Parameters<typeof createConversation>[0]["lines"]) {
    setBusy(true); setError("");
    try {
      await createConversation({ kind: "conversation", language, gap_seconds: script.gap, lines });
      await refresh();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  function clearText() { setText(""); setInstruct(""); textRef.current?.focus(); }
  const canClear = !!text || (isPreset && !!instruct);
  const onKey = (e: KeyboardEvent) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); generate(); } };
  function editJob(j: Job) {   // load a past job back into the editor to tweak and run again
    setLanguage(j.language);
    if (j.kind === "conversation") { setScript(draftFromJob(j)); setMode("conversation"); }
    else { setVoice(`${j.kind}:${j.voice}`); setInstruct(j.instruct ?? ""); setText(j.text); setMode("single"); setOpen(true); }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  async function act(fn: () => Promise<unknown>) {
    try { await fn(); await refresh(); } catch (e) { setError((e as Error).message); }
  }

  return (
    <div className="studio">
      <section className="center">
        <header className="pagehead">
          <div><h1>Studio</h1><p className="muted">{conversations ? "Turn text into natural speech with one voice, or write a conversation between several." : "Turn text into natural speech with a preset or your own cloned voice."}</p></div>
          {conversations && (
            <div className="seg" role="group" aria-label="Mode">
              <button aria-pressed={mode === "single"} onClick={() => setMode("single")}>Single voice</button>
              <button aria-pressed={mode === "conversation"} onClick={() => setMode("conversation")}>Conversation</button>
            </div>
          )}
        </header>
        {mode === "conversation" ? (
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
            <button type="button" className="go-round" aria-label="Generate speech" disabled={!canGenerate} onClick={generate}>
              <Icon name="play" size={14} />
            </button>
          )}
          {!open && <button type="button" className="icon-btn expand-btn" aria-label="Expand" title="Expand" onClick={expand}><Icon name="expand" /></button>}
          <div className="toolbar">
            <label className="chip">
              <Icon name="globe" size={15} />
              <select value={language} onChange={(e) => setLanguage(e.target.value)} aria-label="Language">
                {config.languages.map((l) => <option key={l}>{l}</option>)}
              </select>
            </label>
            {isPreset && (
              <label className="chip grow">
                <Icon name="spark" size={15} />
                <input value={instruct} onChange={(e) => setInstruct(e.target.value)} placeholder="Tone, e.g. angry, or calm and warm (optional)" aria-label="Tone" />
              </label>
            )}
            <button className={`btn small clear${canClear ? " show" : ""}`} onClick={clearText} disabled={!canClear} aria-hidden={!canClear} aria-label="Clear text">
              <Icon name="x" size={14} />Clear
            </button>
            <span className="spacer" />
            {!all && <span className="slots mono small" title="Jobs you can have waiting at once">{activeJobs.length} of {config.max_queued_per_user} job slots used</span>}
            <span className="counter mono">{text.length.toLocaleString()} / {config.max_text_chars.toLocaleString()}</span>
            <button className="btn primary" disabled={!canGenerate} onClick={generate}>
              Generate<kbd className="mono" aria-hidden="true">{isMac ? "⌘ ↵" : "Ctrl ↵"}</kbd>
            </button>
          </div>
        </div>
        )}
        {atLimit && <p className="muted">You have {config.max_queued_per_user} jobs waiting; wait for one to finish.</p>}
        {storageFull && <p className="muted">Your storage is full. Delete some audio to make room.</p>}
        {(error || player.error) && <p className="error" role="alert">{error || player.error}</p>}

        <div className="section-head" ref={listHead}>
          <div className="seg" role="group" aria-label="Filter jobs">
            {(["all", "active", "done", "favorites"] as const).map((f) => (
              <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>{f === "all" ? "All" : f === "active" ? "Active" : f === "done" ? "Done" : "★ Favorites"}</button>
            ))}
          </div>
          <input className="search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search…" aria-label="Search jobs" />
          <span className="spacer" />
          {isAdmin && <label className="inline"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Everyone's jobs</label>}
          <span className="mono small">{total} {total === 1 ? "job" : "jobs"}</span>
        </div>
        {loading ? <div className="list" role="status" aria-label="Loading jobs" style={{ minHeight: pageCount > 1 ? lastH : undefined }}>{[0, 1, 2, 3].map((i) => <div key={i} className="job skel" aria-hidden="true"><i className="sk-dot" /><i className="sk-bar" style={{ width: 90 }} /><i className="sk-bar grow" /><i className="sk-bar" style={{ width: 60 }} /></div>)}</div>
          : jobs.length === 0 && filter === "all" && !needle ? <p className="empty">Nothing yet. Your generated audio will show up here.</p>
          : shownJobs.length === 0 ? <p className="empty">No jobs match{needle ? " your search" : " this filter"}.</p> : (
          <div className="list" ref={listRef} style={{ minHeight: reserve || undefined }}>
            {shownJobs.map((j) => {
              const active = j.state === "queued" || j.state === "running";
              const rowItems = (j: Job): MenuItem[] => [
                ...(j.state === "done" ? [
                  { label: j.favorite ? "Unfavorite" : "Favorite", icon: <Icon name="star" />, onSelect: () => act(() => setFavorite(j.id, !j.favorite)) },
                  { label: "Effects", icon: <Icon name="sliders" />, onSelect: () => openFx(j.id) },
                  { label: "Share", icon: <Icon name="link" />, onSelect: () => setSharing(j) },
                ] : []),
                ...(j.state === "done" && j.audio_url ? [{ label: "Download", icon: <Icon name="download" />, onSelect: () => setDownloading(j) }] : []),
                ...(j.kind !== "conversation" || conversations ? [{ label: "Edit", icon: <Icon name="edit" />, onSelect: () => editJob(j) }] : []),
                ...(j.state === "failed" || j.state === "cancelled" ? [{ label: "Retry", icon: <Icon name="retry" />, onSelect: () => act(() => retryJob(j.id)) }] : []),
                { label: active ? "Cancel" : "Delete", icon: <Icon name={active ? "x" : "trash"} />, danger: true, onSelect: () => (active ? act(() => cancelJob(j.id)) : setPendingDelete(j)) },
              ];
              return (
                <div key={j.id} className={`job ${j.state} ${selected?.id === j.id ? "selected" : ""}`}>
                  {j.state === "done" && j.audio_url ? (
                    <button className="play" aria-label={`${player.playing === j.id ? "Pause" : "Play"} ${j.voice_label}`}
                      onClick={() => player.toggle(j.id, j.audio_url!)}><Icon name={player.playing === j.id ? "pause" : "play"} size={12} /></button>
                  ) : j.state === "running" ? <GenRing done={j.progress.done} total={j.progress.total} />
                    : <span className="lead-icon" aria-hidden="true"><Icon name={j.state === "queued" ? "clock" : "x"} size={15} /></span>}
                  <span className="who">{j.lines
                    ? <AvatarStack speakers={speakersOf(j.lines, imageFor)} />
                    : <Avatar name={j.voice_label} src={j.kind === "clone" ? imageFor(j.voice) : null} />}<span className="ellip">{j.voice_label}</span></span>
                  {j.state === "done"
                    ? <button className="excerpt" title={j.text} aria-pressed={selected?.id === j.id} onClick={() => setSelectedId(j.id)}>{j.text}</button>
                    : <span className="excerpt" tabIndex={0} title={j.text}>{j.state === "failed" ? j.error : j.text}</span>}
                  <CopyTextButton className="copy-text" text={j.text} label={`Copy text of ${j.voice_label}`} onFail={setError} />
                  {j.state === "running" && <GenWave id={j.id} done={j.progress.done} total={j.progress.total} />}
                  {j.state === "done" && <Wave seed={j.id} peaks={j.peaks} play={j.audio_url ? { player, id: j.id, path: j.audio_url } : undefined} count={22} amp={9} colors={j.lines && speakerColors(j.lines, 22)} />}
                  <span className={`meta mono ${j.state}`}>{meta(j)}{all ? ` · ${j.owner}` : ""}</span>
                  {phone ? <MoreMenu label={`More actions for ${j.voice_label}`} items={rowItems(j)} /> : <span className="acts">
                    {j.state === "done" && (
                      <button className={`icon-btn ${j.favorite ? "fav" : ""}`} aria-pressed={!!j.favorite} aria-label={`${j.favorite ? "Unfavorite" : "Favorite"} ${j.voice_label}`}
                        title={j.favorite ? "Remove from favorites" : "Add to favorites"} onClick={() => act(() => setFavorite(j.id, !j.favorite))}><Icon name="star" /></button>
                    )}
                    {j.state === "done" && (
                      <button className={`icon-btn ${j.shares ? "shared" : ""}`} aria-label={`Share ${j.voice_label}`} title={j.shares ? `${j.shares} active ${j.shares === 1 ? "link" : "links"}` : "Share"}
                        onClick={() => setSharing(j)}><Icon name="link" /></button>
                    )}
                    {j.state === "done" && j.audio_url && (
                      <button className="icon-btn" aria-label="Download" title="Download" onClick={() => setDownloading(j)}><Icon name="download" /></button>
                    )}
                    {(j.state === "failed" || j.state === "cancelled") && (
                      <button className="btn small" aria-label="Retry" title="Run this again" onClick={() => act(() => retryJob(j.id))}><Icon name="retry" size={14} />Retry</button>
                    )}
                    <MoreMenu label={`More actions for ${j.voice_label}`} items={rowItems(j).filter((it) => !["Favorite", "Unfavorite", "Share", "Download", "Retry"].includes(it.label))} />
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
        <EffectsPanel key={selected?.id ?? "none"} job={selected} imageFor={imageFor} onClose={drawer.hide} onChange={onFxChange} onSaved={(clip) => { setSelectedId(clip.id); void refresh(); }} />
      </Drawer>
      {pendingDelete && (
        <ConfirmDialog title="Delete this generation?" onCancel={() => setPendingDelete(null)}
          onConfirm={() => { const id = pendingDelete.id; setPendingDelete(null); act(() => deleteJob(id)); }}>
          {pendingDelete.state === "done" ? `“${pendingDelete.text}” by ${pendingDelete.voice_label} will be permanently removed.` : `This ${pendingDelete.state} generation will be permanently removed.`}
        </ConfirmDialog>
      )}
      {downloading && (
        <DownloadDialog job={downloading} onCancel={() => setDownloading(null)}
          onPick={(format) => {
            const j = downloading; setDownloading(null);
            const base = `${j.voice_label}-${j.id.slice(0, 6)}`;
            act(() => format === "mp3" ? downloadAudio(`${j.audio_url!}?format=mp3`, `${base}.mp3`) : downloadAudio(j.audio_url!, `${base}.wav`));
          }} />
      )}
      {sharing && (
        <ShareDialog job={sharing} fx={liveFx.id === sharing.id ? liveFx.fx : NEUTRAL_EFFECTS}
          onClose={() => setSharing(null)} onChanged={() => void refresh()} />
      )}
    </div>
  );
}
