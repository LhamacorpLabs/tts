import { KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import { AppConfig, Job, MusicLimits, MusicParams, NEUTRAL_EFFECTS, cancelJob, createMusic, deleteJob, downloadAudio, getJobs, getJobsPage, retryJob, setFavorite } from "../api";
import ConfirmDialog from "../components/ConfirmDialog";
import DownloadDialog from "../components/DownloadDialog";
import { GenRing, GenWave } from "../components/GenProgress";
import MoreMenu, { MenuItem } from "../components/MoreMenu";
import ShareDialog from "../components/ShareDialog";
import { fmtBytes, storageLevel } from "../components/StorageMeter";
import { reloadStorage, useStorage } from "../storageStore";
import { Icon, SUBMIT_KEYS, Wave, fmtDuration } from "../ui";
import { useAudioPlayer } from "../useAudioPlayer";
import { usePoll } from "../usePoll";

interface Form extends Omit<MusicParams, "seed"> { style: string; lyrics: string; seed: string }   // empty seed: a random one

const DEFAULTS: Form = { style: "", lyrics: "", duration: 60, instrumental: false, seed: "", model: "turbo", use_lm: true, shift: 3 };
const FORM_KEY = "tts.musicForm";
const MAX_SEED = 2 ** 31 - 1;
const PAGE = 10;

function loadForm(): Form {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(FORM_KEY) ?? "{}") }; } catch { return DEFAULTS; }
}

// What made a song, short enough to compare two rows while tuning.
const settings = (p: MusicParams) => `${p.model} · ${p.use_lm ? "planner" : "no planner"} · shift ${p.shift} · seed ${p.seed}`;

function state(j: Job): string {
  switch (j.state) {
    case "done": return `${fmtDuration(j.duration_seconds)}${j.size_bytes ? ` · ${fmtBytes(j.size_bytes)}` : ""}`;
    case "running": return "Generating";
    case "queued": return "Waiting";
    case "failed": return "Failed";
    default: return "Cancelled";
  }
}

export default function Music({ config, limits }: { config: AppConfig; limits: MusicLimits }) {
  const [form, setForm] = useState(loadForm);
  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));
  useEffect(() => { try { localStorage.setItem(FORM_KEY, JSON.stringify(form)); } catch { /* storage unavailable */ } }, [form]);

  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [favorites, setFavorites] = useState(false);
  const [waiting, setWaiting] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pendingDelete, setPendingDelete] = useState<Job | null>(null);
  const [sharing, setSharing] = useState<Job | null>(null);
  const [downloading, setDownloading] = useState<Job | null>(null);
  const player = useAudioPlayer();
  const storage = useStorage();

  const view = `${page}|${favorites}`;
  const viewRef = useRef(view);
  viewRef.current = view;
  const load = useCallback(async () => {
    const [{ rows, total }, active] = await Promise.all([
      getJobsPage({ limit: PAGE, offset: page * PAGE, favorite: favorites, kind: "music" }),
      getJobs({ limit: 50, state: "active" }),
    ]);
    if (`${page}|${favorites}` !== viewRef.current) return;   // another page was picked while this was loading
    if (rows.length === 0 && page > 0) { setPage(page - 1); return; }
    setJobs(rows); setTotal(total); setWaiting(active.length);
  }, [page, favorites]);
  usePoll(load, 4000);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }   // usePoll already fetches on mount
    load().catch((e) => setError((e as Error).message));
  }, [load]);
  const finished = jobs?.filter((j) => j.state === "done").map((j) => j.id).join();
  useEffect(() => { if (finished !== undefined) void reloadStorage(); }, [finished]);

  async function act(fn: () => Promise<unknown>) {
    setError("");
    try { await fn(); await load(); void reloadStorage(); } catch (e) { setError((e as Error).message); }
  }

  const duration = Math.min(Math.max(form.duration, limits.min_seconds), limits.max_seconds);
  const seedOk = form.seed === "" || Number(form.seed) <= MAX_SEED;
  const atLimit = waiting >= config.max_queued_per_user;
  const storageFull = storageLevel(storage) === "full";
  const canGenerate = !busy && !!form.style.trim() && (form.instrumental || !!form.lyrics.trim()) && seedOk && !atLimit && !storageFull;

  async function generate() {
    if (!canGenerate) return;
    setBusy(true);
    const { seed, ...rest } = form;
    // The typed lyrics stay in the form for later, but an instrumental song is not sent any words.
    const lyrics = form.instrumental ? form.lyrics.split("\n").filter((l) => /^\s*\[.*\]\s*$/.test(l)).join("\n") : form.lyrics;
    await act(async () => {
      await createMusic({ ...rest, duration, lyrics, ...(seed === "" ? {} : { seed: Number(seed) }) });
      setPage(0); setFavorites(false);
    });
    setBusy(false);
  }
  const onKey = (e: KeyboardEvent) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void generate(); } };

  function reuse(j: Job) {
    const p = j.params!;
    setForm({ style: j.instruct ?? "", lyrics: j.text, duration: p.duration, instrumental: p.instrumental, seed: String(p.seed),
      model: p.model, use_lm: p.use_lm, shift: p.shift });
  }

  function menu(j: Job): MenuItem[] {
    const active = j.state === "queued" || j.state === "running";
    const items: MenuItem[] = [{ label: "Use these settings", icon: <Icon name="retry" />, onSelect: () => reuse(j) }];
    if (j.state === "done") {
      items.push(
        { label: j.favorite ? "Unfavorite" : "Favorite", icon: <Icon name="star" />, onSelect: () => act(() => setFavorite(j.id, !j.favorite)) },
        { label: "Share", icon: <Icon name="link" />, onSelect: () => setSharing(j) },
        { label: "Download", icon: <Icon name="download" />, onSelect: () => setDownloading(j) },
      );
    }
    if (j.state === "failed" || j.state === "cancelled") items.push({ label: "Retry", icon: <Icon name="retry" />, onSelect: () => act(() => retryJob(j.id)) });
    items.push({ label: active ? "Cancel" : "Delete", icon: <Icon name={active ? "x" : "trash"} />, danger: true,
      onSelect: () => (active ? act(() => cancelJob(j.id)) : setPendingDelete(j)) });
    return items;
  }

  // The dialogs show a job's text; for a song that is the style, as the lyrics may be empty.
  const titled = (j: Job) => ({ ...j, text: j.instruct ?? "" });
  const pageCount = Math.ceil(total / PAGE);

  return (
    <div className="studio">
      <section className="center">
        <header className="pagehead">
          <div><h1>Music <span className="tag">Testing</span></h1><p className="muted">Describe a style, add lyrics or leave it instrumental. English only.</p></div>
        </header>

        <div className="editor music" onKeyDown={onKey}>
          <label className="field">Style
            <textarea value={form.style} onChange={(e) => set("style", e.target.value)} rows={2} maxLength={limits.max_style_chars}
              placeholder="Genre, instruments, mood, tempo. E.g. industrial metal, heavy riffs, double kick, 150 bpm" />
          </label>
          <label className="field">Lyrics
            <textarea value={form.lyrics} onChange={(e) => set("lyrics", e.target.value)} rows={7} maxLength={limits.max_lyrics_chars}
              placeholder={"[verse]\nYour words here\n\n[chorus]\n…"} />
            <span className="muted small">{form.instrumental
              ? "Instrumental: only [section] lines are used, such as [intro] or [breakdown - slow, heavy]."
              : "Mark the parts with [verse], [chorus] and so on."}</span>
          </label>
          <div className="music-row">
            <button type="button" role="switch" aria-checked={form.instrumental} className={`sw ${form.instrumental ? "on" : ""}`}
              onClick={() => set("instrumental", !form.instrumental)}><b />Instrumental</button>
            <label className="music-length">Length <span className="mono">{fmtDuration(duration)}</span>
              <input type="range" aria-label="Length" min={limits.min_seconds} max={limits.max_seconds} step={5} value={duration}
                onChange={(e) => set("duration", Number(e.target.value))} />
            </label>
          </div>
          <details className="music-settings">
            <summary>Model settings</summary>
            <div className="music-grid">
              <label className="field">Model
                <select value={form.model} onChange={(e) => set("model", e.target.value as Form["model"])}>
                  <option value="turbo">Turbo (8 steps, fast)</option>
                  <option value="sft">SFT (50 steps, slower)</option>
                </select>
              </label>
              <label className="field">Shift
                <select value={form.shift} onChange={(e) => set("shift", Number(e.target.value))}>
                  {[1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5].map((v) => <option key={v} value={v}>{v}</option>)}
                </select>
              </label>
              <label className="field">Seed
                <input inputMode="numeric" value={form.seed} placeholder="Random" onChange={(e) => set("seed", e.target.value.replace(/\D/g, ""))} />
              </label>
              <button type="button" role="switch" aria-checked={form.use_lm} className={`sw ${form.use_lm ? "on" : ""}`}
                onClick={() => set("use_lm", !form.use_lm)}><b />Planning model</button>
            </div>
            <p className="muted small">Keep the seed to compare one change at a time. The planning model sketches the song before it is made.</p>
            {!seedOk && <p className="error small">The largest seed is {MAX_SEED}.</p>}
          </details>
          <div className="toolbar">
            <span className="slots mono small">{waiting} of {config.max_queued_per_user} job slots used</span>
            <span className="spacer" />
            <button type="button" className="btn primary" disabled={!canGenerate} onClick={generate}>Generate<kbd className="mono" aria-hidden="true">{SUBMIT_KEYS}</kbd></button>
          </div>
        </div>
        {atLimit && <p className="muted">You have {config.max_queued_per_user} jobs waiting; wait for one to finish.</p>}
        {storageFull && <p className="muted">Your storage is full. Delete some audio and empty the Trash to make room.</p>}
        {(error || player.error) && <p className="error" role="alert">{error || player.error}</p>}

        <div className="section-head">
          <div className="seg" role="group" aria-label="Filter songs">
            <button aria-pressed={!favorites} onClick={() => { setFavorites(false); setPage(0); }}>All</button>
            <button aria-pressed={favorites} onClick={() => { setFavorites(true); setPage(0); }}>Favorites</button>
          </div>
          <span className="spacer" />
          <span className="mono small">{total} {total === 1 ? "song" : "songs"}</span>
        </div>
        {jobs === null ? <p className="muted" role="status">Loading songs…</p>
          : jobs.length === 0 ? <p className="empty">{favorites ? "No favorite songs yet." : "No songs yet. Deleted ones are in the Studio's Trash."}</p> : (
          <div className="list">
            {jobs.map((j) => (
              <div key={j.id} className={`job ${j.state}`}>
                {j.state === "done" && j.audio_url ? (
                  <button className="play" aria-label={`${player.playing === j.id ? "Pause" : "Play"} ${j.voice_label}`}
                    onClick={() => player.toggle(j.id, j.audio_url!)}><Icon name={player.playing === j.id ? "pause" : "play"} size={12} /></button>
                ) : j.state === "running" ? <GenRing done={0} total={0} />
                  : <span className="lead-icon" aria-hidden="true"><Icon name={j.state === "queued" ? "clock" : "x"} size={15} /></span>}
                <span className="who params" title={j.params && settings(j.params)}><span className="ellip mono small">{j.params && settings(j.params)}</span></span>
                <button type="button" className="excerpt" title={j.state === "failed" ? j.error ?? "" : "Use these settings"} onClick={() => reuse(j)}>
                  {j.state === "failed" ? j.error : j.instruct}</button>
                {j.state === "running" && <GenWave id={j.id} done={0} total={0} />}
                {j.state === "done" && <Wave seed={j.id} peaks={j.peaks} play={j.audio_url ? { player, id: j.id, path: j.audio_url } : undefined} count={22} amp={9} />}
                <span className={`meta mono ${j.state}`}>{state(j)}</span>
                <span className="acts"><MoreMenu label={`More actions for ${j.voice_label}`} items={menu(j)} /></span>
              </div>
            ))}
          </div>
        )}
        {pageCount > 1 && (
          <div className="pager">
            <nav className="pager-nav" aria-label="Pages">
              <button className="btn" disabled={page === 0} aria-label="Previous page" onClick={() => setPage(page - 1)}>←</button>
              <span className="mono small music-page">Page {page + 1} of {pageCount}</span>
              <button className="btn" disabled={page >= pageCount - 1} aria-label="Next page" onClick={() => setPage(page + 1)}>→</button>
            </nav>
          </div>
        )}
      </section>

      {pendingDelete && (
        <ConfirmDialog title="Move to Trash?" confirmLabel="Move to Trash" onCancel={() => setPendingDelete(null)}
          onConfirm={() => { const id = pendingDelete.id; setPendingDelete(null); act(() => deleteJob(id)); }}>
          This song will move to the Studio's Trash, where you can restore it{config.trash_retention_days ? ` for ${config.trash_retention_days} days` : ""}.
        </ConfirmDialog>
      )}
      {downloading && (
        <DownloadDialog job={titled(downloading)} onCancel={() => setDownloading(null)}
          onPick={(format) => {
            const j = downloading; setDownloading(null);
            const name = `song-${j.id.slice(0, 6)}`;
            act(() => downloadAudio(format === "mp3" ? `${j.audio_url!}?format=mp3` : j.audio_url!, `${name}.${format}`));
          }} />
      )}
      {sharing && (
        <ShareDialog job={titled(sharing)} player={player} imageFor={() => null} fx={NEUTRAL_EFFECTS}
          onClose={() => setSharing(null)} onChanged={() => void load()} />
      )}
    </div>
  );
}
