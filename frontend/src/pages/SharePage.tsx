import { FormEvent, useEffect, useRef, useState } from "react";
import { ApiError, PublicShare, getPublicShare, unlockShare } from "../api";
import { Avatar, AvatarStack, Icon, Mark, Wave, fmtDuration } from "../ui";
import { usePublicPlayer } from "../usePublicPlayer";

export const shareTokenFromPath = (path = window.location.pathname): string | null => {
  const m = /^\/s\/([^/]+)\/?$/.exec(path);
  return m ? decodeURIComponent(m[1]) : null;
};

type View = { kind: "loading" } | { kind: "gone"; message: string } | { kind: "pin"; lockedSeconds: number } | { kind: "ready"; share: PublicShare };

// What a listener sees at /s/<token>: no sidebar, no sign-in. The link (and the PIN, if the owner set one) is the credential.
export default function SharePage({ token }: { token: string }) {
  const [view, setView] = useState<View>({ kind: "loading" });

  useEffect(() => {
    let alive = true;
    getPublicShare(token).then((s) => {
      if (alive) setView(s.requires_pin ? { kind: "pin", lockedSeconds: s.locked_seconds ?? 0 } : { kind: "ready", share: s });
    }).catch((e: ApiError) => alive && setView({ kind: "gone", message: e.message }));
    return () => { alive = false; };
  }, [token]);

  return (
    <div className="login-wrap">
      <a className="share-home" href="/" aria-label="TTS Studio home"><Mark size={26} /><span>TTS Studio</span></a>
      <div className="share-col">
        <div className="login share-card">
          {view.kind === "loading" && <p className="muted" role="status">Loading…</p>}
          {view.kind === "gone" && (
            <div className="share-note"><span className="big-ic bad"><Icon name="clock" size={22} /></span>
              <h1>This link is no longer available</h1>
              <p className="muted">It expired or the owner turned it off. Ask them for a new one.</p></div>
          )}
          {view.kind === "pin" && <PinForm token={token} lockedSeconds={view.lockedSeconds} onUnlocked={(share) => setView({ kind: "ready", share })} />}
          {view.kind === "ready" && <Listen share={view.share} />}
        </div>
        <p className="share-foot"><Mark size={14} /> Made with TTS Studio</p>
      </div>
    </div>
  );
}

function PinForm({ token, lockedSeconds, onUnlocked }: { token: string; lockedSeconds: number; onUnlocked: (s: PublicShare) => void }) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState(lockedSeconds ? lockText(lockedSeconds) : "");
  const [locked, setLocked] = useState(lockedSeconds > 0);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!pin || busy) return;
    setBusy(true); setError("");
    try { onUnlocked(await unlockShare(token, pin)); }
    catch (err) {
      const status = (err as ApiError).status;
      if (status === 404) { window.location.reload(); return; }   // it expired while the PIN page was open
      setLocked(status === 429); setError((err as Error).message); setPin("");
    } finally { setBusy(false); }
  }

  if (locked) return (
    <div className="share-note"><span className="big-ic bad"><Icon name="lock" size={22} /></span>
      <h1>Too many attempts</h1><p className="muted" role="alert">{error}</p></div>
  );
  return (
    <form className="share-pin" onSubmit={submit}>
      <span className="big-ic"><Icon name="lock" size={22} /></span>
      <div><h1>This recording is protected</h1><p className="muted">Enter the PIN you were given to listen.</p></div>
      <input ref={input} className="pin-input mono" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]*" maxLength={10}
        aria-label="PIN" placeholder="••••••" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} />
      {error && <p className="error small" role="alert">{error}</p>}
      <button className="btn primary wide" disabled={busy || pin.length < 6}>{busy ? "Checking…" : "Unlock"}</button>
    </form>
  );
}

const lockText = (s: number) => { const m = Math.ceil(s / 60); return `Too many attempts. Try again in ${m} minute${m === 1 ? "" : "s"}.`; };

function Listen({ share }: { share: PublicShare }) {
  const player = usePublicPlayer(share.audio_url ?? null);
  const name = share.voice_label ?? "Voice";
  const playing = player.playing !== null;
  return (
    <div className="share-listen">
      <div className="share-who">{share.speakers && share.speakers.length > 1
        ? <AvatarStack size={30} max={4} speakers={share.speakers.map((s) => ({ name: s.name, src: s.image_url }))} />
        : <Avatar name={share.speakers?.[0].name ?? name} size={30} src={share.speakers?.[0].image_url ?? share.image_url} />}<div><b>{name}</b>
        <div className="muted small">{share.language} · {fmtDuration(share.duration_seconds ?? null)}</div></div></div>
      {share.text && <p className="share-quote">{share.text}</p>}
      <div className="share-player">
        <button className="play big-play" aria-label={playing ? "Pause" : "Play"} onClick={() => player.toggle()}><Icon name={playing ? "pause" : "play"} size={18} /></button>
        <Wave seed={share.audio_url ?? name} peaks={share.peaks} count={40} amp={12} big play={{ player, id: "clip", path: "" }} />
      </div>
      {player.error && <p className="error small" role="alert">{player.error}</p>}
      {share.allow_download && share.audio_url && (
        <DownloadSplit url={share.audio_url} />
      )}
    </div>
  );
}

const FORMATS = [{ id: "wav", label: "WAV", note: "lossless" }, { id: "mp3", label: "MP3", note: "smaller file" }] as const;

// One Download button for the chosen format; the chevron opens a small menu to switch between WAV and MP3.
function DownloadSplit({ url }: { url: string }) {
  const [format, setFormat] = useState<"wav" | "mp3">("wav");
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  const href = `${url}${url.includes("?") ? "&" : "?"}download=true${format === "mp3" ? "&format=mp3" : ""}`;
  return (
    <div className="split" ref={box}>
      <div className="split-row">
        <a className="btn primary split-main" href={href} download><Icon name="download" /> Download {format.toUpperCase()}</a>
        <button type="button" className="btn primary split-caret" aria-label="Choose format" aria-haspopup="menu" aria-expanded={open}
          onClick={() => setOpen(!open)}><Icon name="chevron" /></button>
      </div>
      {open && (
        <div className="split-menu" role="menu">
          {FORMATS.map((f) => (
            <button key={f.id} type="button" role="menuitemradio" aria-checked={format === f.id} className={format === f.id ? "on" : ""}
              onClick={() => { setFormat(f.id); setOpen(false); }}>
              <span>{f.label} <small>· {f.note}</small></span>{format === f.id && <Icon name="check" size={15} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
