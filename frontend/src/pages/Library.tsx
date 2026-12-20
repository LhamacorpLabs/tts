import { useCallback, useEffect, useState } from "react";
import { LibraryVoice, addLibraryVoice, getLibrary, getLibraryVoice, removeLibraryVoice } from "../api";
import { Avatar, Icon } from "../ui";

// Voices other people shared. Adding one puts it in your Studio; unsharing by its owner takes it away again.
export default function Library({ onUse, onOpenVoices }: { onUse: (voiceId: string) => void; onOpenVoices: () => void }) {
  const [voices, setVoices] = useState<LibraryVoice[] | null>(null);
  const [linked, setLinked] = useState<LibraryVoice | null>(null);     // a voice opened by its link, which the list may not show
  const [q, setQ] = useState("");
  const [error, setError] = useState("");
  const linkedId = new URLSearchParams(window.location.search).get("voice");

  const refresh = useCallback(async () => {
    try { setVoices(await getLibrary(q)); setError(""); } catch (e) { setError((e as Error).message); }
    if (linkedId) getLibraryVoice(linkedId).then(setLinked).catch(() => setLinked(null));
  }, [q, linkedId]);
  useEffect(() => { const t = setTimeout(() => void refresh(), q ? 250 : 0); return () => clearTimeout(t); }, [refresh, q]);

  async function toggle(v: LibraryVoice) {
    try { await (v.added ? removeLibraryVoice(v.id) : addLibraryVoice(v.id)); await refresh(); } catch (e) { setError((e as Error).message); }
  }

  const list = voices ? (linked && !voices.some((v) => v.id === linked.id) ? [linked, ...voices] : voices) : null;
  return (
    <div className="studio">
      <section className="center">
        <header className="pagehead"><div><h1>Library</h1><p className="muted">Voices shared by other people. Add one to use it in Studio.</p></div>
          <button className="btn" onClick={onOpenVoices}>Share one of yours</button></header>
        <input type="search" className="lsearch" aria-label="Search the library" placeholder="Search by name, description, creator or language" value={q} onChange={(e) => setQ(e.target.value)} />
        {error && <p className="error" role="alert">{error}</p>}
        {list && list.length === 0 && <p className="empty">{q ? "No voices match your search." : "Nobody has shared a voice yet. Share one of yours from the Voices page."}</p>}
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
      </section>
    </div>
  );
}
