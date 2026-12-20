import { FormEvent, useCallback, useRef, useState } from "react";
import { AppConfig, CloneVoice, Voices as VoiceList, deleteVoice, exportAllVoices, exportVoice, getStorage, getVoices, removeVoiceImage, renameVoice, uploadVoice, uploadVoiceImage, Storage } from "../api";
import ConfirmDialog from "../components/ConfirmDialog";
import MoreMenu from "../components/MoreMenu";
import ShareVoiceDialog from "../components/ShareVoiceDialog";
import StorageMeter, { fmtBytes } from "../components/StorageMeter";
import { Avatar, Icon, Wave } from "../ui";
import { useAudioPlayer } from "../useAudioPlayer";
import { usePoll } from "../usePoll";

const isShared = (v: CloneVoice) => !!v.visibility && v.visibility !== "private";

// "Private", "Public · 12 uses" or "Link only · 3 uses": one line under the voice's name.
function VoiceStatus({ voice }: { voice: CloneVoice }) {
  if (!isShared(voice)) return <span className="vstatus"><Icon name="lock" size={13} />Private</span>;
  const n = voice.uses ?? 0;
  return <span className="vstatus live"><Icon name={voice.visibility === "link" ? "link" : "globe"} size={13} />{voice.visibility === "link" ? "Link only" : "Public"}
    <span className="muted">· {n.toLocaleString("en-US")} {n === 1 ? "use" : "uses"}</span></span>;
}

export default function Voices({ config, onUse }: { config: AppConfig; onUse: (voiceId: string) => void }) {
  const [voices, setVoices] = useState<VoiceList | null>(null);
  const [storage, setStorage] = useState<Storage | null>(null);
  const [name, setName] = useState("");
  const [transcript, setTranscript] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sharing, setSharing] = useState<CloneVoice | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ id: string; name: string } | null>(null);
  const player = useAudioPlayer();

  const refresh = useCallback(async () => {
    getStorage().then(setStorage).catch(() => {});   // a meter that cannot load is simply not shown
    setVoices(await getVoices());
  }, []);
  usePoll(refresh, 60000);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!file) return;
    setBusy(true); setError("");
    try {
      await uploadVoice({ name: name.trim(), transcript: transcript.trim(), consent, file });
      setName(""); setTranscript(""); setFile(null); setConsent(false);
      (e.target as HTMLFormElement).reset();
      await refresh();
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }

  async function remove(id: string) {
    try { await deleteVoice(id); await refresh(); } catch (err) { setError((err as Error).message); }
  }

  async function rename(id: string, current: string) {
    const next = window.prompt("Rename voice", current)?.trim();
    if (!next || next === current) return;
    try { await renameVoice(id, next); await refresh(); } catch (err) { setError((err as Error).message); }
  }

  // One hidden file input serves every card: pickImage remembers which voice the chosen file is for.
  const imageInput = useRef<HTMLInputElement>(null);
  const imageFor = useRef<string | null>(null);
  function pickImage(id: string) { imageFor.current = id; imageInput.current?.click(); }
  async function chosenImage(file: File | undefined) {
    const id = imageFor.current;
    if (imageInput.current) imageInput.current.value = "";
    if (!file || !id) return;
    if (!/^image\/(jpeg|png|gif|webp)$/.test(file.type)) return setError("Use a JPEG, PNG, GIF or WebP picture.");
    if (file.size > 1024 * 1024) return setError("The picture must be 1 MB or smaller.");
    setError("");
    try { await uploadVoiceImage(id, file); await refresh(); } catch (err) { setError((err as Error).message); }
  }
  async function dropImage(id: string) {
    try { await removeVoiceImage(id); await refresh(); } catch (err) { setError((err as Error).message); }
  }

  async function exportAll() {
    try { await exportAllVoices(); } catch (err) { setError((err as Error).message); }
  }

  const { min, max } = config.reference_seconds;
  return (
    <div className="studio">
      <section className="center">
        <header className="pagehead"><div><h1>Voices</h1><p className="muted">Your cloned voices are private until you share them.</p></div><StorageMeter storage={storage} /></header>

        <div className="section-head"><h2>My voices</h2><span className="mono small">{voices?.clones.length ?? 0}</span>
          {!!voices?.clones.length && <button className="btn" onClick={() => exportAll()}>Export all</button>}</div>
        {voices && voices.clones.length === 0 && <p className="empty">You have no cloned voices yet. Create one on the right.</p>}
        <input ref={imageInput} type="file" accept="image/jpeg,image/png,image/gif,image/webp" hidden onChange={(e) => void chosenImage(e.target.files?.[0])} />
        <div className="vgrid">
          {voices?.clones.map((v) => (
            <article key={v.id} className="vcard">
              <div className="vhead">
                <Avatar name={v.name} size={44} square src={v.image_url} />
                <div className="vwho"><strong className="vname one">{v.name}</strong><VoiceStatus voice={v} /></div>
                <MoreMenu label={`More actions for ${v.name}`} items={[
                  { label: "Rename", icon: <Icon name="edit" />, onSelect: () => rename(v.id, v.name) },
                  { label: v.image_url ? "Change picture" : "Add picture", icon: <Icon name="upload" />, onSelect: () => pickImage(v.id) },
                  ...(v.image_url ? [{ label: "Remove picture", icon: <Icon name="trash" />, onSelect: () => dropImage(v.id) }] : []),
                  { label: "Export", icon: <Icon name="download" />, onSelect: () => { exportVoice(v.id, v.name).catch((err) => setError((err as Error).message)); } },
                  { label: "Delete", icon: <Icon name="trash" />, danger: true, onSelect: () => setPendingDelete({ id: v.id, name: v.name }) },
                ]} />
              </div>
              <div className="vwave">
                <button className="play ghost" aria-label={`${player.playing === v.id ? "Pause" : "Play"} sample of ${v.name}`}
                  onClick={() => player.toggle(v.id, v.audio_url)}><Icon name={player.playing === v.id ? "pause" : "play"} size={11} /></button>
                <Wave seed={v.id} peaks={v.peaks} play={{ player, id: v.id, path: v.audio_url }} count={26} amp={11} big />
                {!!v.size_bytes && <span className="muted mono small">{fmtBytes(v.size_bytes)}</span>}
              </div>
              <p className="clamp">“{v.ref_text}”</p>
              <div className="vacts">
                <button className="btn grow" onClick={() => onUse(v.id)}>Use in Studio</button>
                <button className={`btn quiet vshare ${isShared(v) ? "live" : ""}`} aria-label={`${isShared(v) ? "Sharing settings for" : "Share"} ${v.name}`}
                  title="Share to the library" onClick={() => setSharing(v)}><Icon name="globe" />{isShared(v) ? "Sharing" : "Share"}</button>
              </div>
            </article>
          ))}
        </div>
        {player.error && <p className="error" role="alert">{player.error}</p>}

        <div className="section-head"><h2>Preset voices</h2><span className="mono small">{voices?.presets.length ?? 0}</span></div>
        <div className="pgrid">
          {voices?.presets.map((p) => <div key={p.id} className="ptile"><Avatar name={p.name} size={30} />{p.name}</div>)}
        </div>
      </section>

      <aside className="inspector">
        <form className="fx" onSubmit={submit}>
          <div>
            <h2>Clone a voice</h2>
            <p className="muted small">One speaker, a clean recording, and the exact words said.</p>
          </div>
          <label className="step"><span className="stephead"><b className="mono">01</b>Name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required />
          </label>
          <label className="step"><span className="stephead"><b className="mono">02</b>Recording</span>
            <span className="dropzone">
              <span className="dz-icon"><Icon name="upload" size={17} /></span>
              <span className="ellip">{file ? <><strong>{file.name}</strong><br /><span className="muted small">click to replace</span></>
                : <><strong>Choose an audio file</strong><br /><span className="muted small">{min} to {max} seconds · one speaker</span></>}</span>
              <input type="file" accept="audio/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} required />
            </span>
          </label>
          <label className="step"><span className="stephead"><b className="mono">03</b>Exact words spoken</span>
            <textarea value={transcript} onChange={(e) => setTranscript(e.target.value)} rows={4} required />
          </label>
          <label className="consent">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            <span>{config.consent_text}</span>
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <button className="btn primary wide" disabled={busy || !consent || !file || !name.trim() || !transcript.trim()}>
            {busy ? "Uploading…" : "Create voice"}
          </button>
        </form>
      </aside>
      {sharing && <ShareVoiceDialog voice={sharing} config={config} onClose={() => setSharing(null)} onDone={() => void refresh()} />}
      {pendingDelete && (
        <ConfirmDialog title="Delete this voice?" onCancel={() => setPendingDelete(null)}
          onConfirm={() => { const id = pendingDelete.id; setPendingDelete(null); remove(id); }}>
          {`“${pendingDelete.name}” will be permanently removed.`}
        </ConfirmDialog>
      )}
    </div>
  );
}
