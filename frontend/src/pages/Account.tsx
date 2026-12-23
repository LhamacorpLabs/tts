import { FormEvent, useEffect, useState } from "react";
import { Session } from "../api";
import { AuthUser, getAuthUser, removeAvatar, resendVerification, updateProfile, uploadAvatar } from "../authApi";
import { useProfile } from "../avatar";
import ProfilePicture, { Note, Notice } from "../components/ProfilePicture";

// Name and email changes need the current password; the picture is its own upload endpoint.
export default function Account({ session, onChanged }: { session: Session; onChanged: () => void }) {
  const { avatar } = useProfile(session.token);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [version, setVersion] = useState(0);
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [note, setNote] = useState<Note>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    getAuthUser(session.token).then((u) => { setUser(u); setDisplayName(u.displayName ?? ""); setEmail(u.email ?? ""); })
      .catch((e) => setNote({ kind: "error", text: (e as Error).message }));
  }, [session.token, version]);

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
  return (
    <section className="center account">
      <header className="pagehead"><div><h1>Account</h1><p className="muted">Your profile is shared across every app that uses this sign-in.</p></div></header>

      <ProfilePicture current={avatar} hasPicture={!!user?.avatarUpdatedAt} initial={shown.slice(0, 1).toUpperCase()}
        onUpload={async (file) => { await uploadAvatar(session.token, file); setVersion((v) => v + 1); onChanged(); }}
        onRemove={async () => { await removeAvatar(session.token); setVersion((v) => v + 1); onChanged(); }} />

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
