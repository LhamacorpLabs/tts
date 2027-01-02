import { useEffect, useState, useRef } from "react";
import { useModal } from "../a11y";
import { Effects, Job, Share, createShare, getShares, isNeutral, revokeShare, shareUrl } from "../api";
import { copyText } from "../copyText";
import { Avatar, AvatarStack, Icon, fmtDuration, speakersOf } from "../ui";
import type { useAudioPlayer } from "../useAudioPlayer";

const EXPIRY: { label: string; hours: number | null }[] = [
  { label: "1 hour", hours: 1 }, { label: "24 hours", hours: 24 }, { label: "7 days", hours: 24 * 7 },
  { label: "30 days", hours: 24 * 30 }, { label: "Never", hours: null },
];

export function describeEffects(fx: Effects): string {
  const parts: string[] = [];
  if (fx.speed !== 1) parts.push(`speed ${fx.speed}×`);
  if (fx.pitch) parts.push(`pitch ${fx.pitch > 0 ? "+" : ""}${fx.pitch} st`);
  if (fx.bass) parts.push(`bass ${fx.bass > 0 ? "+" : ""}${fx.bass} dB`);
  if (fx.treble) parts.push(`treble ${fx.treble > 0 ? "+" : ""}${fx.treble} dB`);
  if (fx.reverb) parts.push(`reverb ${fx.reverb}`);
  if (fx.telephone) parts.push("telephone");
  if (fx.compress) parts.push("compressor");
  if (fx.volume) parts.push(`volume ${fx.volume > 0 ? "+" : ""}${fx.volume} dB`);
  return parts.join(", ");
}

const randomPin = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b % 10).join("");

function ago(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  const [n, unit] = s < 3600 ? [Math.floor(s / 60), "minute"] : s < 86400 ? [Math.floor(s / 3600), "hour"] : [Math.floor(s / 86400), "day"];
  return n < 1 ? "just now" : `${n} ${unit}${n === 1 ? "" : "s"} ago`;
}
function left(iso: string): string {
  const s = (new Date(iso).getTime() - Date.now()) / 1000;
  if (s < 3600) return `${Math.max(1, Math.ceil(s / 60))} min left`;
  if (s < 86400) return `${Math.ceil(s / 3600)} h left`;
  const d = Math.ceil(s / 86400);
  return `${d} day${d === 1 ? "" : "s"} left`;
}

function Facts({ share }: { share: Share }) {
  return (
    <dl className="sh-facts">
      <div><dt>Expires</dt><dd>{share.expires_at ? left(share.expires_at) : "Never"}</dd></div>
      <div><dt>Download</dt><dd>{share.allow_download ? "Allowed" : "Play only"}</dd></div>
      <div><dt>Audio</dt><dd>{share.with_effects ? "With effects" : "Original"}</dd></div>
    </dl>
  );
}

function CopyButton({ text, label, className = "btn small quiet", icon = false }: { text: string; label: string; className?: string; icon?: boolean }) {
  const [done, setDone] = useState(false);
  async function copy() {
    if (await copyText(text)) { setDone(true); setTimeout(() => setDone(false), 1800); }
  }
  return <button type="button" className={className} onClick={copy}>{icon && <Icon name={done ? "check" : "copy"} size={14} />}{done ? "Copied" : label}</button>;
}

function LinkField({ url }: { url: string }) {
  return (
    <div className="sh-url">
      <input readOnly className="mono" value={url} aria-label="Link" onFocus={(e) => e.target.select()} />
      <CopyButton text={url} label="Copy link" className="btn small primary" icon />
    </div>
  );
}

// Hidden until asked for, so it is not on screen for anyone looking over their shoulder.
function PinRow({ pin }: { pin: string | null }) {
  const [shown, setShown] = useState(false);
  if (!pin) return <p className="sh-pin missing small muted">This link was made before PINs could be looked up, so its PIN is not saved. Revoke it and make a new link to get one you can see.</p>;
  return (
    <div className="sh-pin">
      <span className="small muted">PIN</span>
      <span className="mono sh-pinval" aria-label={shown ? `PIN ${pin}` : "PIN hidden"}>{shown ? pin : "•".repeat(pin.length)}</span>
      <button className="btn small quiet" aria-pressed={shown} onClick={() => setShown((v) => !v)}>{shown ? "Hide" : "Show PIN"}</button>
      <CopyButton text={pin} label="Copy PIN" />
    </div>
  );
}

function LinkCard({ share, confirming, onAsk, onKeep, onRevoke }: { share: Share; confirming: boolean; onAsk: () => void; onKeep: () => void; onRevoke: () => void }) {
  const meta = `${share.opened ? `Opened ${share.opened} ${share.opened === 1 ? "time" : "times"}` : "Not opened yet"} · ${ago(share.created_at)}`;
  const title = share.has_pin ? "PIN protected" : "Public link";
  const icon = <span className={`sh-ic ${share.expired ? "off" : share.has_pin ? "pin" : ""}`}><Icon name={share.has_pin ? "lock" : "globe"} size={18} /></span>;
  if (share.expired) {
    // Nothing left to copy or look up, so an expired link takes one line.
    return (
      <div className="sh-card sh-row sh-pad expired">
        {icon}
        <span className="sh-title"><span><b>{title}</b> <span className="tag bad">Expired</span></span><span className="muted small">{meta}</span></span>
        <button className="btn small quiet sh-danger" onClick={onRevoke}>Remove</button>
      </div>
    );
  }
  return (
    <div className="sh-card">
      <div className="sh-pad sh-stack">
        <div className="sh-row">
          {icon}
          <span className="sh-title"><b>{title}</b><span className="muted small">{share.has_pin ? "Listeners need the PIN to play" : "Anyone with the link can listen"}</span></span>
          <span className="tag good">Active</span>
        </div>
        <LinkField url={shareUrl(share)} />
        {share.has_pin && <PinRow pin={share.pin} />}
      </div>
      <Facts share={share} />
      {confirming ? (
        <div className="sh-foot confirm">
          <span className="small">Anyone using this link loses access.</span>
          <span className="btnline">
            <button className="btn small quiet" onClick={onKeep}>Keep</button>
            <button className="btn small destructive" onClick={onRevoke}>Revoke link</button>
          </span>
        </div>
      ) : (
        <div className="sh-foot">
          <span className="muted small">{meta}</span>
          <span className="btnline">
            <a className="btn small quiet" href={shareUrl(share)} target="_blank" rel="noreferrer"><Icon name="external" size={14} />Open</a>
            <button className="btn small quiet sh-danger" onClick={onAsk}>Revoke</button>
          </span>
        </div>
      )}
    </div>
  );
}

function Option({ title, note, checked, disabled, onChange }: { title: string; note: string; checked: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className={`sh-opt ${disabled ? "off" : ""}`}>
      <span className="sh-title"><b>{title}</b><span className="muted small">{note}</span></span>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

type Step = { kind: "create" } | { kind: "created"; share: Share; pin: string | null } | { kind: "manage" };

export default function ShareDialog({ job, fx, player, imageFor, onClose, onChanged }: {
  job: Job; fx: Effects; player: ReturnType<typeof useAudioPlayer>; imageFor: (id: string) => string | null; onClose: () => void; onChanged: () => void
}) {
  const [step, setStep] = useState<Step>(job.shares ? { kind: "manage" } : { kind: "create" });
  const [shares, setShares] = useState<Share[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const hasFx = !isNeutral(fx);
  const [withFx, setWithFx] = useState(hasFx);
  const [access, setAccess] = useState<"public" | "pin">("public");
  const [pin, setPin] = useState(randomPin);
  const [hours, setHours] = useState<number | null>(24 * 7);
  const [download, setDownload] = useState(false);
  const [showText, setShowText] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);

  const box = useRef<HTMLDivElement>(null);
  useModal(box, onClose);

  const reload = () => getShares(job.id).then(setShares).catch((e) => setError(e.message));
  useEffect(() => { if (step.kind === "manage") void reload(); }, [step.kind]);   // eslint-disable-line react-hooks/exhaustive-deps

  const pinOk = access === "public" || /^\d{6,10}$/.test(pin);

  async function create() {
    setBusy(true); setError("");
    try {
      const share = await createShare(job.id, {
        ...(access === "pin" ? { pin } : {}), expires_in_hours: hours, allow_download: download, show_text: showText,
        ...(withFx && hasFx ? { effects: fx } : {}),
      });
      onChanged();
      setStep({ kind: "created", share, pin: access === "pin" ? pin : null });
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function revoke(token: string) {
    setError(""); setConfirming(null);
    try { await revokeShare(token); onChanged(); await reload(); } catch (e) { setError((e as Error).message); }
  }

  const expired = shares?.filter((s) => s.expired).length ?? 0;
  const active = (shares?.length ?? 0) - expired;
  const title = step.kind === "create" ? "New link" : step.kind === "created" ? "Link ready" : "Share";
  const subtitle = step.kind === "create" ? "No account needed to listen"
    : step.kind === "created" ? (step.pin ? "Send your listener both the link and the PIN" : "Copy it and send it to anyone")
    : shares ? `${active} active ${active === 1 ? "link" : "links"}${expired ? `, ${expired} expired` : ""}` : "Loading…";
  const playing = player.playing === job.id;
  const clip = (
    <div className="sh-clip">
      {job.lines
        ? <AvatarStack speakers={speakersOf(job.lines, imageFor)} size={36} />
        : <Avatar name={job.voice_label} size={36} src={job.kind === "clone" ? imageFor(job.voice) : null} />}
      <span className="sh-title">
        <span className="ellip"><b>{job.voice_label}</b> <span className="muted small">· {fmtDuration(job.duration_seconds)}</span></span>
        <span className="muted small ellip">{job.text}</span>
      </span>
      {job.audio_url && (
        <button className="sh-play" aria-label={playing ? "Pause clip" : "Play clip"} onClick={() => player.toggle(job.id, job.audio_url!)}>
          <Icon name={playing ? "pause" : "play"} size={12} />
        </button>
      )}
    </div>
  );

  return (
    <div className="modal-scrim" onClick={onClose}>
      <div className="dialog sharedlg" ref={box} role="dialog" aria-modal="true" aria-labelledby="share-title" onClick={(e) => e.stopPropagation()}>
        <div className="sh-head">
          <div>
            <h2 id="share-title">{title}</h2>
            <p className="muted small">{subtitle}</p>
          </div>
          <button className="icon-btn" aria-label="Close" onClick={onClose}><Icon name="x" /></button>
        </div>

        {step.kind === "create" && (
          <>
            <div className="sh-body">
              {clip}
              <div className="field"><label>Access</label>
                <div className="sh-seg" role="group" aria-label="Access">
                  <button aria-pressed={access === "public"} onClick={() => setAccess("public")}><Icon name="globe" size={15} />Public</button>
                  <button aria-pressed={access === "pin"} onClick={() => setAccess("pin")}><Icon name="lock" size={15} />PIN protected</button>
                </div>
                {access === "pin" && (
                  <>
                    <div className="sh-url">
                      <input className="mono sh-pininput" inputMode="numeric" maxLength={10} value={pin} aria-label="PIN" onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} />
                      <button type="button" className="btn small quiet" onClick={() => setPin(randomPin())}>New PIN</button>
                    </div>
                    <span className="muted small">6 to 10 digits. Locked for 15 min after 5 wrong tries.</span>
                  </>
                )}
              </div>
              <div className="field"><label>Expires after</label>
                <div className="sh-chips" role="group" aria-label="Expires after">
                  {EXPIRY.map((o) => <button key={o.label} aria-pressed={hours === o.hours} onClick={() => setHours(o.hours)}>{o.label}</button>)}
                </div>
              </div>
              <div className="sh-card sh-opts">
                <Option title="Allow download" note="Adds a download button. Audio that plays can still be captured." checked={download} onChange={setDownload} />
                <Option title={job.kind === "music" ? "Show the lyrics" : "Show the text"} note={job.kind === "music" ? "Displays them under the player" : "Displays the script under the player"} checked={showText} onChange={setShowText} />
                {job.kind !== "music" && <Option title="Include effects" checked={withFx && hasFx} disabled={!hasFx} onChange={setWithFx}
                  note={hasFx ? `Shared as you hear it now: ${describeEffects(fx)}` : "No effects set, so the original is shared"} />}
              </div>
              {error && <p className="error" role="alert">{error}</p>}
            </div>
            <div className="sh-bar">
              {job.shares
                ? <button className="btn quiet" onClick={() => setStep({ kind: "manage" })}>Back</button>
                : <button className="btn quiet" onClick={onClose}>Cancel</button>}
              <button className="btn primary" disabled={busy || !pinOk} onClick={create}>{busy ? (withFx && hasFx ? "Rendering…" : "Creating…") : "Create link"}</button>
            </div>
          </>
        )}

        {step.kind === "created" && (
          <>
            <div className="sh-body">
              <div className="sh-done">
                <span className="sh-ic"><Icon name="check" size={24} /></span>
                <b>{step.pin ? "PIN protected link created" : "Public link created"}</b>
              </div>
              <LinkField url={shareUrl(step.share)} />
              {step.pin && (
                <div className="sh-url">
                  <input readOnly className="mono sh-pininput" value={step.pin} aria-label="PIN" />
                  <CopyButton text={step.pin} label="Copy PIN" />
                </div>
              )}
              <div className="sh-card"><Facts share={step.share} /></div>
            </div>
            <div className="sh-bar">
              <a className="btn quiet" href={shareUrl(step.share)} target="_blank" rel="noreferrer"><Icon name="external" size={15} />Open page</a>
              <button className="btn" onClick={onClose}>Done</button>
            </div>
          </>
        )}

        {step.kind === "manage" && (
          <>
            <div className="sh-body">
              {clip}
              {shares?.map((s) => (
                <LinkCard key={s.id} share={s} confirming={confirming === s.id}
                  onAsk={() => setConfirming(s.id)} onKeep={() => setConfirming(null)} onRevoke={() => revoke(s.id)} />
              ))}
              {shares?.length === 0 && <p className="empty">No links yet.</p>}
              {error && <p className="error" role="alert">{error}</p>}
            </div>
            <div className="sh-bar">
              <button className="btn" onClick={() => { setError(""); setStep({ kind: "create" }); }}><Icon name="plus" size={15} />New link</button>
              <button className="btn quiet" onClick={onClose}>Done</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
