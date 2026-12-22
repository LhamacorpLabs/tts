import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppConfig, LibraryVoice, addLibraryVoice, getLibrary, getLibraryVoice, removeLibraryVoice } from "../api";
import { useModal } from "../a11y";
import MoreMenu from "../components/MoreMenu";
import SharePicker from "../components/SharePicker";
import UseVoiceButton from "../components/UseVoiceButton";
import { Avatar, Icon } from "../ui";

const ADDED_MS = 700;   // how long the check shows before the mic takes its place

type Sort = "uses" | "new" | "name";
const SORTS: { id: Sort; label: string }[] = [{ id: "uses", label: "Most used" }, { id: "new", label: "Newest" }, { id: "name", label: "Name A–Z" }];

// Voices other people shared. Adding one puts it in your Studio; unsharing by its owner takes it away again.
export default function Library({ config, onUse, onOpenVoices }: { config: AppConfig; onUse: (voiceId: string) => void; onOpenVoices: () => void }) {
  const [voices, setVoices] = useState<LibraryVoice[] | null>(null);
  const [linked, setLinked] = useState<LibraryVoice | null>(null);     // a voice opened by its link, which the list may not show
  const [q, setQ] = useState("");
  const [error, setError] = useState("");
  const [sharing, setSharing] = useState(false);
  const shareBox = useRef<HTMLDivElement>(null);
  useModal(shareBox, () => setSharing(false), sharing);
  const [scope, setScope] = useState<"all" | "mine">("all");
  const [lang, setLang] = useState("");                                 // "" = every language
  const [sort, setSort] = useState<Sort>("uses");
  const linkedId = new URLSearchParams(window.location.search).get("voice");

  const refresh = useCallback(async () => {
    try { setVoices(await getLibrary(q)); setError(""); } catch (e) { setError((e as Error).message); }
    if (linkedId) getLibraryVoice(linkedId).then(setLinked).catch(() => setLinked(null));
  }, [q, linkedId]);
  useEffect(() => { const t = setTimeout(() => void refresh(), q ? 250 : 0); return () => clearTimeout(t); }, [refresh, q]);

  const [justAdded, setJustAdded] = useState<string[]>([]);
  const timers = useRef<number[]>([]);
  useEffect(() => () => timers.current.forEach((t) => window.clearTimeout(t)), []);

  async function toggle(v: LibraryVoice) {
    try {
      if (v.added) await removeLibraryVoice(v.id);
      else {
        await addLibraryVoice(v.id);
        setJustAdded((ids) => [...ids, v.id]);
        timers.current.push(window.setTimeout(() => setJustAdded((ids) => ids.filter((id) => id !== v.id)), ADDED_MS));
      }
      await refresh();
    } catch (e) { setError((e as Error).message); }
  }

  const base = voices ? (linked && !voices.some((v) => v.id === linked.id) ? [linked, ...voices] : voices) : null;
  const scoped = useMemo(() => base?.filter((v) => scope === "all" || v.mine) ?? null, [base, scope]);
  const languages = useMemo(() => {
    const counts = new Map<string, number>();
    for (const v of scoped ?? []) if (v.language) counts.set(v.language, (counts.get(v.language) ?? 0) + 1);
    return [...counts].sort((a, b) => a[0].localeCompare(b[0]));
  }, [scoped]);
  const list = useMemo(() => {
    if (!scoped) return null;
    const rows = scoped.filter((v) => !lang || v.language === lang);
    const by = { uses: (a: LibraryVoice, b: LibraryVoice) => b.uses - a.uses,
      new: (a: LibraryVoice, b: LibraryVoice) => (b.shared_at ?? "").localeCompare(a.shared_at ?? ""),
      name: (a: LibraryVoice, b: LibraryVoice) => a.name.localeCompare(b.name) }[sort];
    return [...rows].sort(by);
  }, [scoped, lang, sort]);
  const filtered = scope === "mine" || !!lang;
  return (
    <div className="lib">
        <div className="ltools">
          <input type="search" className="lsearch" aria-label="Search the library" placeholder="Search by name, creator or language" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="mfilter" role="group" aria-label="Show">
            <button aria-pressed={scope === "all"} onClick={() => setScope("all")}>All {base?.length}</button>
            <button aria-pressed={scope === "mine"} onClick={() => setScope("mine")}>Yours {base?.filter((v) => v.mine).length}</button>
          </div>
          <span className="spacer" />
          <button className="btn quiet" onClick={() => setSharing(true)}><Icon name="globe" size={16} />Share one of yours</button>
          {(languages.length > 1 || !!lang) && (
            <label className="lsort"><span className="muted">Language</span>
              <select value={lang} onChange={(e) => setLang(e.target.value)}>
                <option value="">All</option>
                {languages.map(([l, n]) => <option key={l} value={l}>{l} ({n})</option>)}
                {!!lang && !languages.some(([l]) => l === lang) && <option value={lang}>{lang} (0)</option>}
              </select></label>)}
          <label className="lsort"><span className="muted">Sort</span>
            <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>{SORTS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
        </div>
        <p className="sr-only" aria-live="polite">{list ? `${list.length} ${list.length === 1 ? "voice" : "voices"}` : ""}</p>
        {error && <p className="error" role="alert">{error}</p>}
        {list && list.length === 0 && <p className="empty">{q ? "No voices match your search." : filtered ? "No voices match these filters." : "Nobody has shared a voice yet. Share one of yours from the Voices page."}</p>}
        <div className="mgrid">
          {list?.map((v) => {
            // Your own voice says "you"; if it was shared anonymously, keep showing that others see no name.
            const owner = !v.mine ? v.owner : v.owner === "Anonymous" ? "Anonymous (you)" : "you";
            return (
              <article key={v.id} className={`mcard ${v.id === linkedId ? "picked" : ""}`}>
                <Avatar name={v.name} size={48} square src={v.image_url} />
                <div className="vwho">
                  <strong className="vname one">{v.name}</strong>
                  <span className="mmeta">by {owner}{v.language && ` · ${v.language}`}</span>
                  <span className="mmeta">{v.uses.toLocaleString("en-US")} {v.uses === 1 ? "use" : "uses"}{v.visibility === "link" && " · Link only"}</span>
                  {v.description && <span className="mdesc" tabIndex={0} title={v.description}>{v.description}</span>}
                </div>
                {/* The menu comes first, so the mic or add button lines up on every card. */}
                {v.added && !v.mine && !justAdded.includes(v.id) && <MoreMenu label={`More actions for ${v.name}`} items={[
                  { label: "Remove", icon: <Icon name="trash" />, onSelect: () => void toggle(v) },
                ]} />}
                {justAdded.includes(v.id)
                  ? <button key="added" className="madd done" aria-label={`${v.name} added`} aria-disabled="true"><Icon name="check" size={16} /></button>
                  : v.mine || v.added
                    ? <UseVoiceButton name={v.name} onUse={() => onUse(v.id)} />
                    : <button key="add" className="madd" aria-label={`Add ${v.name} to my voices`} title="Add to my voices" onClick={() => toggle(v)}><Icon name="plus" size={16} /></button>}
              </article>
            );
          })}
        </div>
      {sharing && (
        <div className="modal-scrim" onClick={() => setSharing(false)}>
          <div ref={shareBox} className="dialog wide" role="dialog" aria-modal="true" aria-label="Share a voice" onClick={(e) => e.stopPropagation()}>
            <SharePicker config={config} active onClose={() => setSharing(false)} onDone={() => { setSharing(false); void refresh(); }} onOpenVoices={() => { setSharing(false); onOpenVoices(); }} />
          </div>
        </div>
      )}
    </div>
  );
}
