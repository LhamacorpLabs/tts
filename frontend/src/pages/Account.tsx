import { FormEvent, useEffect, useRef, useState } from "react";
import { Session } from "../api";
import { AuthUser, getAuthUser, removeAvatar, resendVerification, updateProfile, uploadAvatar } from "../authApi";
import { useProfile } from "../avatar";

type Note = { kind: "ok" | "error"; text: string } | null;
const Notice = ({ note }: { note: Note }) => note && <p className={`note ${note.kind}`} role={note.kind === "error" ? "alert" : "status"}>{note.text}</p>;

// Mockup of a profile page against auth-service: picture, display name and email. Name and email changes
// need the current password (POST /api/users/update-profile); the picture is its own upload endpoint.
export default function Account({ session, onChanged }: { session: Session; onChanged: () => void }) {
  const { avatar } = useProfile(session.token);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [version, setVersion] = useState(0);
  const [preview, setPreview] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [picNote, setPicNote] = useState<Note>(null);
  const [note, setNote] = useState<Note>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    getAuthUser(session.token).then((u) => { setUser(u); setDisplayName(u.displayName ?? ""); setEmail(u.email ?? ""); })
      .catch((e) => setNote({ kind: "error", text: (e as Error).message }));
  }, [session.token, version]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  async function pick(file: File | undefined) {
    if (!file) return;
    setPicNote(null);
    if (!/^image\/(jpeg|png|gif)$/.test(file.type)) return setPicNote({ kind: "error", text: "Use a JPEG, PNG or GIF." });
    if (file.size > 1_048_576) return setPicNote({ kind: "error", text: "The picture must be 1 MB or smaller." });
    setBusy(true);
    try { await uploadAvatar(session.token, file); setPreview(URL.createObjectURL(file)); setPicNote({ kind: "ok", text: "Picture updated." }); onChanged(); }
    catch (e) { setPicNote({ kind: "error", text: (e as Error).message }); }
    finally { setBusy(false); if (fileRef.current) fileRef.current.value = ""; }
  }
  async function remove() {
    setBusy(true); setPicNote(null);
    try { await removeAvatar(session.token); setPreview(null); setPicNote({ kind: "ok", text: "Picture removed." }); onChanged(); }
    catch (e) { setPicNote({ kind: "error", text: (e as Error).message }); }
    finally { setBusy(false); }
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!user) return;
    const body: { currentPassword: string; displayName?: string; email?: string } = { currentPassword: password };
    if (displayName.trim() !== (user.displayName ?? "")) body.displayName = displayName.trim();
    if (email.trim() && email.trim() !== (user.email ?? "")) body.email = email.trim();
    if (body.displayName === undefined && body.email === undefined) return setNote({ kind: "error", text: "Nothing to save yet." });
    setBusy(true); setNote(null);
    try {
      await updateProfile(session.token, body);
      setPassword(""); setVersion((v) => v + 1); onChanged();
      setNote({ kind: "ok", text: body.email ? `Saved. We sent a confirmation link to ${body.email}; the change applies once you click it.` : "Saved." });
    } catch (err) { setNote({ kind: "error", text: (err as Error).message }); }
    finally { setBusy(false); }
  }
  async function resend() {
    try { await resendVerification(session.token); setNote({ kind: "ok", text: "Verification email sent." }); }
    catch (err) { setNote({ kind: "error", text: (err as Error).message }); }
  }

  const dirty = !!user && (displayName.trim() !== (user.displayName ?? "") || (!!email.trim() && email.trim() !== (user.email ?? "")));
  const shown = displayName.trim() || user?.username || session.username;
  const pic = preview ?? (user?.avatarUpdatedAt ? avatar : null);
  return (
    <section className="center account">
      <header className="pagehead"><div><h1>Account</h1><p className="muted">Your profile is shared across every app that uses this sign-in.</p></div></header>

      <section className="account-card">
        <h2>Profile picture</h2>
        <div className="account-pic">
          <span className="initial big" aria-hidden="true">{pic ? <img src={pic} alt="" /> : shown.slice(0, 1).toUpperCase()}</span>
          <div>
            <div className="btnline">
              <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/gif" hidden onChange={(e) => pick(e.target.files?.[0])} />
              <button className="btn" disabled={busy} onClick={() => fileRef.current?.click()}>Upload new picture</button>
              {user?.avatarUpdatedAt && <button className="btn" disabled={busy} onClick={remove}>Remove</button>}
            </div>
            <p className="muted small">JPEG, PNG or GIF, up to 1 MB. It is cropped to a square.</p>
          </div>
        </div>
        <Notice note={picNote} />
      </section>

      <form className="account-card fx" onSubmit={save}>
        <h2>Details</h2>
        <label className="step"><span className="stephead">Username</span><input value={user?.username ?? session.username} disabled /></label>
        <label className="step"><span className="stephead">Display name</span><input value={displayName} maxLength={50} placeholder={user?.username ?? ""} onChange={(e) => setDisplayName(e.target.value)} />
          <span className="muted small">Shown instead of your username. Leave blank to use the username.</span></label>
        <label className="step"><span className="stephead">Email</span><input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          {user && (user.pendingEmail
            ? <span className="muted small">Waiting for you to confirm <b>{user.pendingEmail}</b>. Your current email stays until then.</span>
            : user.email && !user.emailVerified
              ? <span className="muted small">Not verified. <button type="button" className="textbtn underline" onClick={resend}>Resend the link</button></span>
              : null)}</label>
        <Notice note={note} />
        {dirty && (
          <div className="savebar" role="region" aria-label="Unsaved changes">
            <span className="soft">Unsaved changes</span>
            <input type="password" autoComplete="current-password" aria-label="Current password" placeholder="Current password" value={password} onChange={(e) => setPassword(e.target.value)} />
            <button type="button" className="btn quiet small" onClick={() => { setDisplayName(user?.displayName ?? ""); setEmail(user?.email ?? ""); setPassword(""); }}>Discard</button>
            <button className="btn primary small" disabled={busy || !user || !password}>Save changes</button>
          </div>
        )}
      </form>
    </section>
  );
}
