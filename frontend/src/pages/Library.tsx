import { useCallback, useEffect, useMemo, useState } from "react";
import { AppConfig, LibraryVoice, addLibraryVoice, getLibrary, getLibraryVoice, removeLibraryVoice } from "../api";
import SharePicker from "../components/SharePicker";
import { Avatar, Icon } from "../ui";

type Sort = "uses" | "new" | "name";
const SORTS: { id: Sort; label: string }[] = [{ id: "uses", label: "Most used" }, { id: "new", label: "Newest" }, { id: "name", label: "Name A–Z" }];

// Voices other people shared. Adding one puts it in your Studio; unsharing by its owner takes it away again.
export default function Library({ config, onUse, onOpenVoices }: { config: AppConfig; onUse: (voiceId: string) => void; onOpenVoices: () => void }) {
  const [voices, setVoices] = useState<LibraryVoice[] | null>(null);
  const [linked, setLinked] = useState<LibraryVoice | null>(null);     // a voice opened by its link, which the list may not show
  const [q, setQ] = useState("");
  const [error, setError] = useState("");
  const [sharing, setSharing] = useState(false);
  const [scope, setScope] = useState<"all" | "mine">("all");
  const [lang, setLang] = useState("");                                 // "" = every language
  const [sort, setSort] = useState<Sort>("uses");
  const linkedId = new URLSearchParams(window.location.search).get("voice");

  const refresh = useCallback(async () => {
    try { setVoices(await getLibrary(q)); setError(""); } catch (e) { setError((e as Error).message); }
    if (linkedId) getLibraryVoice(linkedId).then(setLinked).catch(() => setLinked(null));
  }, [q, linkedId]);
  useEffect(() => { const t = setTimeout(() => void refresh(), q ? 250 : 0); return () => clearTimeout(t); }, [refresh, q]);

  async function toggle(v: LibraryVoice) {
    try { await (v.added ? removeLibraryVoice(v.id) : addLibraryVoice(v.id)); await refresh(); } catch (e) { setError((e as Error).message); }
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
          <input type="search" className="lsearch" aria-label="Search the library" placeholder="Search by name, description, creator or language" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="seg" role="group" aria-label="Show">
            <button aria-pressed={scope === "all"} onClick={() => setScope("all")}>All</button>
            <button aria-pressed={scope === "mine"} onClick={() => setScope("mine")}>Yours</button>
          </div>
          <span className="spacer" />
          <button className="btn" onClick={() => setSharing(true)}><Icon name="globe" size={16} />Share one of yours</button>
          <label className="lsort"><span className="muted">Sort</span>
            <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>{SORTS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
        </div>
        {languages.length > 1 && (
          <div className="langrow" role="group" aria-label="Language">
            <span className="eyebrow">Language</span>
            <button className="chip" aria-pressed={!lang} onClick={() => setLang("")}>All <span>{scoped?.length}</span></button>
            {languages.map(([l, n]) => <button key={l} className="chip" aria-pressed={lang === l} onClick={() => setLang(lang === l ? "" : l)}>{l} <span>{n}</span></button>)}
          </div>)}
        {list && list.length > 0 && <p className="muted small" aria-live="polite">{list.length} {list.length === 1 ? "voice" : "voices"}</p>}
        {error && <p className="error" role="alert">{error}</p>}
        {list && list.length === 0 && <p className="empty">{q ? "No voices match your search." : filtered ? "No voices match these filters." : "Nobody has shared a voice yet. Share one of yours from the Voices page."}</p>}
        <div className="vgrid">
          {list?.map((v) => (
            <article key={v.id} className={`vcard ${v.id === linkedId ? "picked" : ""}`}>
              <div className="vhead"><Avatar name={v.name} size={44} square src={v.image_url} /><div className="vwho"><strong className="vname">{v.name}</strong><span className="muted small">by {v.owner}</span></div></div>
              {v.description && <p className="clamp">{v.description}</p>}
              <div className="tagrow">
                {v.language && <span className="tag">{v.language}</span>}
                {v.visibility === "link" && <span className="tag"><Icon name="lock" size={12} />Link only</span>}
                {v.mine && <span className="tag on">Yours</span>}
                <span className="tag">{v.uses} {v.uses === 1 ? "generation" : "generations"}</span>
              </div>
              <div className="vacts">
                {v.mine ? <button className="btn grow" onClick={() => onUse(v.id)}>Use in Studio</button>
                  : v.added ? <>
                    <button className="btn grow" onClick={() => onUse(v.id)}>Use in Studio</button>
                    <button className="btn quiet" onClick={() => toggle(v)}>Remove</button></>
                  : <button className="btn grow" onClick={() => toggle(v)}>Add to my voices</button>}
              </div>
            </article>
          ))}
        </div>
      {sharing && (
        <div className="modal-scrim" onClick={() => setSharing(false)}>
          <div className="dialog wide" role="dialog" aria-modal="true" aria-label="Share a voice" onClick={(e) => e.stopPropagation()}>
            <SharePicker config={config} active onClose={() => setSharing(false)} onDone={() => { setSharing(false); void refresh(); }} onOpenVoices={() => { setSharing(false); onOpenVoices(); }} />
          </div>
        </div>
      )}
    </div>
  );
}
