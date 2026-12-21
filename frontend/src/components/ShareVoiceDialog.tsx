import { FormEvent, useEffect, useState } from "react";
import { AppConfig, CloneVoice, libraryLink, shareVoice, unshareVoice } from "../api";
import { Avatar } from "../ui";
import CopyTextButton from "./CopyTextButton";

// Publish one of your cloned voices to the library, or take it back. `onDone` runs after either, so the list can refresh.
export default function ShareVoiceDialog({ voice, config, onClose, onDone }:
  { voice: CloneVoice; config: AppConfig; onClose: () => void; onDone: () => void }) {
  const shared = !!voice.visibility && voice.visibility !== "private";
  const [description, setDescription] = useState(voice.description ?? "");
  const [language, setLanguage] = useState(voice.language ?? config.languages[0] ?? "English");
  const [visibility, setVisibility] = useState<"public" | "link">(voice.visibility === "link" ? "link" : "public");
  const [anonymous, setAnonymous] = useState(!!voice.anonymous);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onEsc);
    return () => window.removeEventListener("keydown", onEsc);
  }, [onClose]);

  async function run(action: () => Promise<unknown>) {
    setBusy(true); setError("");
    try { await action(); onDone(); onClose(); } catch (e) { setError((e as Error).message); setBusy(false); }
  }
  const submit = (e: FormEvent) => { e.preventDefault(); void run(() => shareVoice(voice.id, { description: description.trim(), language, visibility, consent, anonymous })); };

  return (
    <div className="modal-scrim" onClick={onClose}>
      <form className="dialog wide" role="dialog" aria-modal="true" aria-labelledby="sv-title" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="vhead"><Avatar name={voice.name} size={40} square src={voice.image_url} />
          <div><h2 id="sv-title">{shared ? "Sharing settings" : "Share this voice"}</h2><p className="muted small">{voice.name}</p></div></div>
        <p className="muted small">Others can generate speech with it. They never get your reference recording or its words, and they cannot clone it. You can unshare at any time; audio people already made stays theirs.</p>
        <label className="step"><span className="stephead">Description</span>
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={160} placeholder="What it sounds like and what it suits" /></label>
        <label className="step"><span className="stephead">Language</span>
          <select value={language} onChange={(e) => setLanguage(e.target.value)}>{config.languages.map((l) => <option key={l}>{l}</option>)}</select></label>
        <fieldset className="choices"><legend className="stephead">Who can use it</legend>
          <label className="choice"><input type="radio" name="vis" checked={visibility === "public"} onChange={() => setVisibility("public")} />
            <span><b>Public library</b><small>Listed for everyone signed in to find and use.</small></span></label>
          <label className="choice"><input type="radio" name="vis" checked={visibility === "link"} onChange={() => setVisibility("link")} />
            <span><b>Anyone with the link</b><small>Not listed. Only people you send the link to.</small></span></label>
        </fieldset>
        <label className="consent"><input type="checkbox" checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} />
          <span>Publish anonymously. The library shows "Anonymous" instead of your name.</span></label>
        {!shared && <label className="consent"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          <span>I have the speaker's permission to share this voice and let others generate speech with it.</span></label>}
        {shared && <div className="btnline"><span className="small muted">Link</span><CopyTextButton text={libraryLink(voice.id)} label="Copy link" onFail={setError} /></div>}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dialog-actions">
          {shared && <button type="button" className="btn destructive" disabled={busy} onClick={() => run(() => unshareVoice(voice.id))}>Unshare</button>}
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || (!shared && !consent)}>{shared ? "Save" : "Share voice"}</button>
        </div>
      </form>
    </div>
  );
}
