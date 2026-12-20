import { useEffect, useState } from "react";
import { Effects, Job, Share, createShare, getShares, isNeutral, revokeShare, shareUrl } from "../api";
import { Icon } from "../ui";

const EXPIRY: { label: string; hours: number | null }[] = [
  { label: "Never (until I revoke it)", hours: null }, { label: "In 1 hour", hours: 1 }, { label: "In 24 hours", hours: 24 },
  { label: "In 7 days", hours: 24 * 7 }, { label: "In 30 days", hours: 24 * 30 },
];

// "speed 1.5×, reverb 0.3, telephone": what the effects switch will bake into the shared copy.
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

function Tags({ share }: { share: Share }) {
  return (
    <div className="tagrow">
      {share.expired && <span className="tag bad">Expired</span>}
      <span className={`tag ${share.has_pin ? "" : "on"}`}><Icon name={share.has_pin ? "lock" : "globe"} size={12} />{share.has_pin ? "PIN" : "Public"}</span>
      <span className="tag"><Icon name="clock" size={12} />{share.expires_at ? (share.expired ? "Expired" : left(share.expires_at)) : "Never expires"}</span>
      <span className="tag"><Icon name={share.allow_download ? "download" : "play"} size={12} />{share.allow_download ? "Download" : "Play only"}</span>
      <span className="tag"><Icon name="sliders" size={12} />{share.with_effects ? "Effects" : "Original audio"}</span>
    </div>
  );
}

function CopyButton({ text, label = "Copy", light = false, small = false }: { text: string; label?: string; light?: boolean; small?: boolean }) {
  const [done, setDone] = useState(false);
  async function copy() {
    try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1800); } catch { /* the field stays selectable */ }
  }
  return <button type="button" className={`btn ${light ? "light" : ""} ${small ? "small" : ""}`} onClick={copy}>{done ? "Copied" : label}</button>;
}

// The PIN of one of the owner's links, hidden until asked for so it is not on screen for anyone looking over their shoulder.
function PinRow({ pin }: { pin: string | null }) {
  const [shown, setShown] = useState(false);
  if (!pin) return <p className="lc-pin missing small muted">This link was made before PINs could be looked up, so its PIN is not saved. Revoke it and make a new link to get one you can see.</p>;
  return (
    <div className="lc-pin">
      <span className="small muted">PIN</span>
      <span className="mono pinval" aria-label={shown ? `PIN ${pin}` : "PIN hidden"}>{shown ? pin : "•".repeat(pin.length)}</span>
      <span className="btnline">
        <button className="btn small" aria-pressed={shown} onClick={() => setShown((v) => !v)}>{shown ? "Hide" : "Show PIN"}</button>
        <CopyButton text={pin} label="Copy PIN" small />
      </span>
    </div>
  );
}

type Step = { kind: "create" } | { kind: "created"; share: Share; pin: string | null } | { kind: "manage" };

export default function ShareDialog({ job, fx, onClose, onChanged }: { job: Job; fx: Effects; onClose: () => void; onChanged: () => void }) {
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

  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onEsc);
    return () => window.removeEventListener("keydown", onEsc);
  }, [onClose]);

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

  const title = step.kind === "create" ? "Share this generation" : step.kind === "created" ? "Link ready" : "Shared links";
  const active = shares?.filter((s) => !s.expired).length ?? 0;
  return (
    <div className="modal-scrim" onClick={onClose}>
      <div className="dialog sharedlg" role="dialog" aria-modal="true" aria-labelledby="share-title" onClick={(e) => e.stopPropagation()}>
        <div className="dialog-head">
          <div>
            <h2 id="share-title">{title}</h2>
            <p className="muted">{step.kind === "create" ? "Anyone with the link can listen. No account needed."
              : step.kind === "created" ? (step.pin ? "Copy it now. The PIN is shown only once." : "Anyone with this link can listen.")
              : shares ? `${active} active ${active === 1 ? "link" : "links"} for this generation.` : "Loading…"}</p>
          </div>
          <button className="icon-btn" aria-label="Close" onClick={onClose}><Icon name="x" /></button>
        </div>

        {step.kind === "create" && (
          <>
            <div className="quote"><span className="eyebrow">{job.voice_label} · {Math.round(job.duration_seconds ?? 0)}s</span><span className="txt">{job.text}</span></div>

            <label className={`switch ${hasFx ? "" : "off"}`}>
              <input type="checkbox" checked={withFx && hasFx} disabled={!hasFx} onChange={(e) => setWithFx(e.target.checked)} />
              <span>Include current effects<small>{hasFx
                ? `Shares the audio exactly as you hear it now: ${describeEffects(fx)}. The original is not touched.`
                : "No effects are set, so the original audio is shared. Adjust the sliders first to share an edited copy."}</small></span>
            </label>

            <div className="field"><span>Access</span>
              <div className="seg" role="group" aria-label="Access">
                <button aria-pressed={access === "public"} onClick={() => setAccess("public")}>Public link</button>
                <button aria-pressed={access === "pin"} onClick={() => setAccess("pin")}>PIN protected</button>
              </div></div>
            {access === "pin" && (
              <label className="field">PIN <span className="muted small">6 to 10 digits. Locked for 15 min after 5 wrong tries.</span>
                <span className="row">
                  <input className="mono" inputMode="numeric" maxLength={10} value={pin} aria-label="PIN" onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} />
                  <button type="button" className="btn" onClick={() => setPin(randomPin())}>Generate</button></span></label>
            )}

            <label className="field">Expires
              <select value={String(hours)} onChange={(e) => setHours(e.target.value === "null" ? null : Number(e.target.value))}>
                {EXPIRY.map((o) => <option key={o.label} value={String(o.hours)}>{o.label}</option>)}</select></label>

            <label className="switch"><input type="checkbox" checked={download} onChange={(e) => setDownload(e.target.checked)} />
              <span>Allow download<small>Shows a Download button on the shared page. Off hides it, but anyone determined can still capture audio they can play.</small></span></label>
            <label className="switch"><input type="checkbox" checked={showText} onChange={(e) => setShowText(e.target.checked)} />
              <span>Show the text<small>Displays what was said under the player. Off by default.</small></span></label>

            {error && <p className="error" role="alert">{error}</p>}
            <div className="dialog-actions">
              {job.shares ? <button className="btn" onClick={() => setStep({ kind: "manage" })}>Back</button> : <button className="btn" onClick={onClose}>Cancel</button>}
              <button className="btn primary" disabled={busy || !pinOk} onClick={create}>{busy ? (withFx && hasFx ? "Rendering…" : "Creating…") : "Create link"}</button>
            </div>
          </>
        )}

        {step.kind === "created" && (
          <>
            <div className="field"><span>Link</span>
              <div className="linkbox"><input readOnly value={shareUrl(step.share)} aria-label="Link" onFocus={(e) => e.target.select()} /><CopyButton text={shareUrl(step.share)} light /></div></div>
            {step.pin && (
              <div className="field"><span>PIN</span>
                <div className="linkbox"><input readOnly className="mono pinshow" value={step.pin} aria-label="PIN" /><CopyButton text={step.pin} /></div></div>
            )}
            <Tags share={step.share} />
            <div className="dialog-actions"><button className="btn primary" onClick={onClose}>Done</button></div>
          </>
        )}

        {step.kind === "manage" && (
          <>
            <div className="linklist">
              {shares?.map((s) => (
                <div key={s.id} className={`linkcard ${s.expired ? "expired" : ""}`}>
                  <div className="lc-head">
                    <span className={`lc-ic ${s.has_pin ? "" : "pub"}`}><Icon name={s.has_pin ? "lock" : "globe"} size={16} /></span>
                    <div className="lc-title">
                      <b>{s.has_pin ? "PIN protected" : "Public link"}</b>
                      <span className="muted small"><span>{ago(s.created_at)}</span><i aria-hidden="true">·</i><span>Opened {s.opened} {s.opened === 1 ? "time" : "times"}</span></span>
                    </div>
                    {s.expired && <span className="tag bad">Expired</span>}
                  </div>
                  <div className="lc-meta">
                    <span><Icon name="clock" size={13} />{s.expires_at ? (s.expired ? "Expired" : left(s.expires_at)) : "Never expires"}</span>
                    <span><Icon name={s.allow_download ? "download" : "play"} size={13} />{s.allow_download ? "Download allowed" : "Play only"}</span>
                    <span><Icon name="sliders" size={13} />{s.with_effects ? "With effects" : "Original audio"}</span>
                  </div>
                  {s.has_pin && !s.expired && <PinRow pin={s.pin} />}
                  {!s.expired && (
                    <div className="linkbox"><input readOnly value={shareUrl(s)} aria-label="Link" onFocus={(e) => e.target.select()} /><CopyButton text={shareUrl(s)} label="Copy link" /></div>
                  )}
                  <div className="lc-foot">
                    {confirming === s.id ? (
                      <>
                        <span className="small muted">Anyone using this link loses access.</span>
                        <span className="btnline">
                          <button className="btn small" onClick={() => setConfirming(null)}>Cancel</button>
                          <button className="btn small destructive" onClick={() => revoke(s.id)}>Confirm</button>
                        </span>
                      </>
                    ) : <button className="textbtn danger" onClick={() => setConfirming(s.id)}>Revoke</button>}
                  </div>
                </div>
              ))}
            </div>
            {shares?.length === 0 && <p className="empty">No links yet.</p>}
            {error && <p className="error" role="alert">{error}</p>}
            <button className="btn wide newlink" onClick={() => { setError(""); setStep({ kind: "create" }); }}><Icon name="plus" size={14} /> New link</button>
          </>
        )}
      </div>
    </div>
  );
}
