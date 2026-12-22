import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { AppConfig, CloneVoice, Voices as VoiceList, deleteVoice, exportAllVoices, exportVoice, getLibrary, getVoices, removeVoiceImage, renameVoice, getTranscription, transcribeVoice, uploadVoice, uploadVoiceImage } from "../api";
import Library from "./Library";
import { useModal } from "../a11y";
import ConfirmDialog from "../components/ConfirmDialog";
import MoreMenu from "../components/MoreMenu";
import ShareVoiceDialog from "../components/ShareVoiceDialog";
import UseVoiceButton from "../components/UseVoiceButton";
import { Avatar, Icon } from "../ui";
import { useAudioPlayer } from "../useAudioPlayer";
import { usePoll } from "../usePoll";

const isShared = (v: CloneVoice) => !!v.visibility && v.visibility !== "private";

// "Shared" covers both public and link-only voices.
type Filter = "all" | "shared" | "private";
const FILTERS: { id: Filter; label: string; match: (v: CloneVoice) => boolean }[] = [
  { id: "all", label: "All", match: () => true },
  { id: "shared", label: "Shared", match: isShared },
  { id: "private", label: "Private", match: (v) => !isShared(v) },
];

// "Private", "Public · 12 uses" or "Link only · 3 uses": one line under the voice's name.
function VoiceStatus({ voice }: { voice: CloneVoice }) {
  if (!isShared(voice)) return <span className="vstatus"><Icon name="lock" size={13} />Private</span>;
  const n = voice.uses ?? 0;
  return <span className="vstatus live"><Icon name={voice.visibility === "link" ? "link" : "globe"} size={13} />{voice.visibility === "link" ? "Link only" : "Public"}
    <span className="muted">· {n.toLocaleString("en-US")} {n === 1 ? "use" : "uses"}</span></span>;
}

export type VoicesTab = "mine" | "library" | "presets";

export default function Voices({ config, tab, onTab, onUse }: { config: AppConfig; tab: VoicesTab | "mine" | "library"; onTab: (t: VoicesTab) => void; onUse: (voiceId: string) => void }) {
  const [presetsTab, setPresetsTab] = useState(false);
  const shown: VoicesTab = tab === "library" ? "library" : presetsTab ? "presets" : "mine";
  const goTab = (t: VoicesTab) => { setPresetsTab(t === "presets"); onTab(t); };
  const [voices, setVoices] = useState<VoiceList | null>(null);
  const [name, setName] = useState("");
  const [transcript, setTranscript] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [consent, setConsent] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [suggested, setSuggested] = useState(false);     // the text came from the speech model, not from the person
  const [checked, setChecked] = useState(false);         // ...and the person confirmed it matches the recording
  const [clipUrl, setClipUrl] = useState("");
  const [note, setNote] = useState("");
  const attempt = useRef(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sharing, setSharing] = useState<CloneVoice | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ id: string; name: string } | null>(null);
  const player = useAudioPlayer();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [libraryCount, setLibraryCount] = useState<number | null>(null);   // voices others shared, for the tab
  const [step, setStep] = useState(0);   // the clone dialog: 0 closed, then 1 recording, 2 words, 3 details

  const refresh = useCallback(async () => {
    getLibrary("").then((l) => setLibraryCount(l.length)).catch(() => {});   // a count that cannot load is simply left off
    setVoices(await getVoices());
  }, []);
  usePoll(refresh, 60000);

  // A preview of the chosen clip, so the person can listen while checking the suggested words.
  useEffect(() => {
    if (!file || typeof URL.createObjectURL !== "function") { setClipUrl(""); return; }
    const url = URL.createObjectURL(file);
    setClipUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  async function suggest(chosen: File) {
    const mine = ++attempt.current;                      // a newer pick makes an older answer stale
    setTranscribing(true); setNote(""); setSuggested(false); setChecked(false);
    try {
      let t = await transcribeVoice(chosen);
      t = await getTranscription(t.id);
      while (t.state === "queued" || t.state === "running") {      // it waits its turn on the GPU, like a job
        await new Promise((r) => setTimeout(r, t.state === "queued" ? 1500 : 800));
        if (mine !== attempt.current) return;
        t = await getTranscription(t.id);
      }
      if (mine !== attempt.current) return;
      if (t.state === "failed") throw new Error(t.error || "The transcription failed.");
      const text = t.text;
      if (text) { setTranscript(text); setSuggested(true); }
      else setNote("No speech was found in this clip. Type the words yourself.");
    } catch (err) {
      if (mine === attempt.current) setNote(`${(err as Error).message}`);
    } finally { if (mine === attempt.current) setTranscribing(false); }
  }

  // Choosing a recording never starts a transcription: some people type the words themselves. The "Transcribe" button
  // appears once there is a recording. A new file only discards a suggestion, never words the person typed.
  function pick(chosen: File | null) {
    attempt.current++; setTranscribing(false);            // an answer still on its way belongs to the old file
    if (suggested) setTranscript("");
    setFile(chosen); setSuggested(false); setChecked(false); setNote("");
  }

  function transcribe() {
    if (!file) return;
    if (transcript.trim() && !suggested && !window.confirm("Replace the words you typed with an automatic transcription?")) return;
    void suggest(file);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!file) return;
    setBusy(true); setError("");
    try {
      await uploadVoice({ name: name.trim(), transcript: transcript.trim(), consent, file });
      attempt.current++;
      setName(""); setTranscript(""); setFile(null); setConsent(false); setSuggested(false); setChecked(false); setNote("");
      setStep(0); onTab("mine"); setPresetsTab(false); setQuery(""); setFilter("all");   // so the new voice is in view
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
  const clones = voices?.clones ?? [];
  const wanted = query.trim().toLowerCase();
  const visible = clones.filter((v) => FILTERS.find((f) => f.id === filter)!.match(v) && v.name.toLowerCase().includes(wanted));
  const wordsOk = !!transcript.trim() && !transcribing && !(suggested && !checked);
  const canNext = step === 1 ? !!file : step === 2 ? wordsOk : false;
  const closeWizard = () => { attempt.current++; setTranscribing(false); setStep(0); };
  const STEPS = ["Recording", "Words", "Details"];
  const wizard = useRef<HTMLFormElement>(null);
  useModal(wizard, closeWizard, step > 0);
  // Each step starts in its own field: the button that led here is disabled or gone.
  useEffect(() => { wizard.current?.querySelector<HTMLElement>(`[data-step="${step}"]`)?.focus(); }, [step]);
  return (
    <div className="studio">
      <section className="center">
        <header className="pagehead"><h1>Voices</h1>
          <div className="pageactions"><button className="btn primary" onClick={() => setStep(1)}><Icon name="plus" size={16} />Clone a voice</button></div></header>

        <div className="tabs" role="group" aria-label="Voices">
          <button aria-pressed={shown === "mine"} onClick={() => goTab("mine")}>My voices<span className="count" aria-hidden="true">{voices?.clones.length ?? 0}</span></button>
          <button aria-pressed={shown === "library"} onClick={() => goTab("library")}>Library{libraryCount !== null && <span className="count" aria-hidden="true">{libraryCount}</span>}</button>
          <button aria-pressed={shown === "presets"} onClick={() => goTab("presets")}>Presets<span className="count" aria-hidden="true">{voices?.presets.length ?? 0}</span></button>
        </div>

        {shown === "mine" && (
          <>
            <input ref={imageInput} type="file" accept="image/jpeg,image/png,image/gif,image/webp" hidden onChange={(e) => void chosenImage(e.target.files?.[0])} />
            {!!clones.length && (
              <div className="mbar">
                <input className="lsearch msearch" type="search" aria-label="Search your voices" placeholder="Search voices" value={query} onChange={(e) => setQuery(e.target.value)} />
                <div className="mfilter" role="group" aria-label="Filter your voices">
                  {FILTERS.map((f) => <button key={f.id} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>{f.label} {clones.filter(f.match).length}</button>)}
                </div>
                <span className="spacer" />
                <button className="btn small quiet" onClick={() => exportAll()}>Export all</button>
              </div>
            )}
            <div className="mgrid">
              {visible.map((v) => {
                const playing = player.playing === v.id;
                return (
                  <article key={v.id} className={`mcard ${playing ? "playing" : ""}`}>
                    <button className="mplay" aria-label={`${playing ? "Pause" : "Play"} sample of ${v.name}`} onClick={() => player.toggle(v.id, v.audio_url)}>
                      <Avatar name={v.name} size={48} square src={v.image_url} />
                      <span className="mplay-icon"><Icon name={playing ? "pause" : "play"} size={14} /></span>
                    </button>
                    <div className="vwho"><strong className="vname one">{v.name}</strong><VoiceStatus voice={v} /></div>
                    <UseVoiceButton name={v.name} onUse={() => onUse(v.id)} />
                    <MoreMenu label={`More actions for ${v.name}`} items={[
                      { label: isShared(v) ? "Sharing settings" : "Share", icon: <Icon name="globe" />, onSelect: () => setSharing(v) },
                      { label: "Rename", icon: <Icon name="edit" />, onSelect: () => rename(v.id, v.name) },
                      { label: v.image_url ? "Change picture" : "Add picture", icon: <Icon name="upload" />, onSelect: () => pickImage(v.id) },
                      ...(v.image_url ? [{ label: "Remove picture", icon: <Icon name="trash" />, onSelect: () => dropImage(v.id) }] : []),
                      { label: "Export", icon: <Icon name="download" />, onSelect: () => { exportVoice(v.id, v.name).catch((err) => setError((err as Error).message)); } },
                      { label: "Delete", icon: <Icon name="trash" />, danger: true, onSelect: () => setPendingDelete({ id: v.id, name: v.name }) },
                    ]} />
                  </article>
                );
              })}
            </div>
            {!!clones.length && !visible.length && <p className="empty">No voices match.</p>}
            {voices && !clones.length && <button className="newtile" onClick={() => setStep(1)}><span className="newtile-icon"><Icon name="plus" size={22} /></span><b>Clone a new voice</b>
              <span className="muted small">Upload {min} to {max} seconds of clean speech. It takes about a minute.</span></button>}
            {player.error && <p className="error" role="alert">{player.error}</p>}
          </>
        )}

        {shown === "library" && <Library config={config} onUse={onUse} onOpenVoices={() => goTab("mine")} />}

        {shown === "presets" && (
          <>
            <p className="muted">Built-in voices, ready to use. They need no recording and no consent.</p>
            <div className="pgrid">
              {voices?.presets.map((p) => <div key={p.id} className="ptile"><Avatar name={p.name} size={30} />{p.name}</div>)}
            </div>
          </>
        )}
      </section>

      {step > 0 && (
        <div className="modal-scrim" onClick={closeWizard}>
          <form ref={wizard} className="dialog wizard" role="dialog" aria-modal="true" aria-labelledby="clone-title" onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => { e.preventDefault(); if (step === 3) void submit(e); else if (canNext) setStep(step + 1); }}>
            <div className="wiz-head">
              <div><h2 id="clone-title">Clone a voice</h2><p className="muted small">{step === 1 ? "One speaker, a clean recording." : step === 2 ? "The exact words said in the recording." : "Name it and confirm you may use this voice."}</p></div>
              <button type="button" className="icon-btn" aria-label="Close" onClick={closeWizard}><Icon name="x" /></button>
            </div>
            <ol className="wiz-steps" aria-label="Progress">
              {STEPS.map((l, i) => <li key={l} className={step === i + 1 ? "on" : step > i + 1 ? "done" : ""} aria-current={step === i + 1 ? "step" : undefined}><i />{i + 1}. {l}</li>)}
            </ol>

            <div className="wiz-body" hidden={step !== 1}>
              <label className="step"><span className="stephead">Recording</span>
                <span className="dropzone">
                  <span className="dz-icon"><Icon name="upload" size={17} /></span>
                  <span className="ellip">{file ? <><strong>{file.name}</strong><br /><span className="muted small">click to replace</span></>
                    : <><strong>Choose an audio file</strong><br /><span className="muted small">{min} to {max} seconds · one speaker</span></>}</span>
                  <input data-autofocus data-step="1" type="file" accept="audio/*" onChange={(e) => pick(e.target.files?.[0] ?? null)} />
                </span>
              </label>
              {clipUrl && <audio className="clip" controls src={clipUrl} aria-label="Preview of the recording" />}
              <p className="tip"><Icon name="info" size={15} />Use a quiet room and no music. Clear, natural speech clones best.</p>
            </div>

            <div className="wiz-body" hidden={step !== 2}>
              {clipUrl && <audio className="clip" controls src={clipUrl} aria-label="Preview of the recording" />}
              <label className="step"><span className="stephead">Exact words spoken</span>
                <textarea data-step="2" value={transcript} onChange={(e) => { setTranscript(e.target.value); setChecked(false); }} rows={5}
                  disabled={transcribing} placeholder={transcribing ? "Waiting for the GPU, then transcribing…" : "Type the words, or use Transcribe automatically"} />
              </label>
              <button type="button" className="btn" disabled={transcribing || !file} onClick={transcribe}><Icon name="wand" size={15} />
                {transcribing ? "Transcribing…" : suggested ? "Transcribe again" : "Transcribe automatically"}
              </button>
              {note && <p className="muted small" role="status">{note}</p>}
              {suggested && (
                <label className="consent">
                  <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
                  <span>Suggested automatically. I listened to the recording and these are the exact words spoken.</span>
                </label>
              )}
            </div>

            <div className="wiz-body" hidden={step !== 3}>
              <label className="step"><span className="stephead">Name</span>
                <input data-step="3" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="e.g. Narration" />
              </label>
              <label className="consent">
                <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                <span>{config.consent_text}</span>
              </label>
              {error && <p className="error" role="alert">{error}</p>}
            </div>

            <div className="dialog-actions">
              <button type="button" className="btn quiet" onClick={() => (step === 1 ? closeWizard() : setStep(step - 1))}>{step === 1 ? "Cancel" : "Back"}</button>
              <span className="spacer" />
              {step < 3
                ? <button type="submit" className="btn primary" disabled={!canNext}>Continue</button>
                : <button type="submit" className="btn primary" disabled={busy || transcribing || !consent || !file || !name.trim() || !transcript.trim() || (suggested && !checked)}>{busy ? "Uploading…" : "Create voice"}</button>}
            </div>
          </form>
        </div>
      )}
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
