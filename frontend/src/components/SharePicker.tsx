import { useEffect, useState } from "react";
import { AppConfig, CloneVoice, getVoices } from "../api";
import { Avatar, Icon } from "../ui";
import ShareVoiceDialog from "./ShareVoiceDialog";

const isShared = (v: CloneVoice) => !!v.visibility && v.visibility !== "private";

// "Share one of yours" from the Library: pick one of your cloned voices, then the usual sharing form.
export default function SharePicker({ config, onClose, onDone, onOpenVoices }:
  { config: AppConfig; onClose: () => void; onDone: () => void; onOpenVoices: () => void }) {
  const [clones, setClones] = useState<CloneVoice[] | null>(null);
  const [picked, setPicked] = useState<CloneVoice | null>(null);
  const [error, setError] = useState("");

  useEffect(() => { getVoices().then((v) => setClones(v.clones)).catch((e: Error) => setError(e.message)); }, []);
  useEffect(() => {
    if (picked) return;                       // the form below handles its own Escape
    const onEsc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onEsc);
    return () => window.removeEventListener("keydown", onEsc);
  }, [onClose, picked]);

  if (picked) return <ShareVoiceDialog voice={picked} config={config} onClose={() => setPicked(null)} onDone={() => { onDone(); onClose(); }} />;
  return (
    <div className="modal-scrim" onClick={onClose}>
      <div className="dialog wide sharepick" role="dialog" aria-modal="true" aria-labelledby="sp-title" onClick={(e) => e.stopPropagation()}>
        <div className="dialog-head"><div><h2 id="sp-title">Share a voice</h2><p className="muted small">Pick one of your cloned voices to put in the Library.</p></div>
          <button className="icon-btn" aria-label="Close" onClick={onClose}>×</button></div>
        {error && <p className="error" role="alert">{error}</p>}
        {clones && clones.length === 0 && <p className="empty">You have no cloned voices yet.</p>}
        <ul className="pickrows">
          {clones?.map((v) => (
            <li key={v.id}>
              <Avatar name={v.name} size={40} square src={v.image_url} />
              <div className="grow"><strong className="ellip">{v.name}</strong>
                <span className={`vstatus ${isShared(v) ? "live" : ""}`}><Icon name={isShared(v) ? (v.visibility === "link" ? "link" : "globe") : "lock"} size={13} />
                  {isShared(v) ? `${v.visibility === "link" ? "Link only" : "Shared"} · ${v.uses ?? 0} ${v.uses === 1 ? "generation" : "generations"}` : "Private"}</span></div>
              <button className={isShared(v) ? "btn" : "btn primary"} aria-label={`${isShared(v) ? "Settings" : "Share"}: ${v.name}`} onClick={() => setPicked(v)}>{isShared(v) ? "Settings" : "Share"}</button>
            </li>))}
        </ul>
        <p className="muted small pickfoot">Don't see it? <button className="linkbtn" onClick={() => { onClose(); onOpenVoices(); }}>Clone a new voice</button> on the Voices page first.</p>
      </div>
    </div>
  );
}
