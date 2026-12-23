import { FormEvent, useEffect, useState } from "react";
import { Session } from "../api";
import { useProfile } from "../avatar";
import ProfilePicture, { Note, Notice } from "../components/ProfilePicture";
import { Profile, changePassword, getProfile, removeAvatar, setDisplayName, uploadAvatar } from "../localApi";

// The account page in standalone mode: no email, and the password is changed right here.
export default function LocalAccount({ session, onChanged }: { session: Session; onChanged: () => void }) {
  const { avatar } = useProfile(session.token, 0, "standalone");
  const [user, setUser] = useState<Profile | null>(null);
  const [name, setName] = useState("");
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [nameNote, setNameNote] = useState<Note>(null);
  const [passwordNote, setPasswordNote] = useState<Note>(null);

  const show = (u: Profile) => { setUser(u); setName(u.displayName ?? ""); };
  useEffect(() => { getProfile(session.token).then(show).catch((e) => setNameNote({ kind: "error", text: (e as Error).message })); }, [session.token]);

  async function saveName(e: FormEvent) {
    e.preventDefault(); setNameNote(null);
    try { show(await setDisplayName(session.token, name)); onChanged(); setNameNote({ kind: "ok", text: "Saved." }); }
    catch (err) { setNameNote({ kind: "error", text: (err as Error).message }); }
  }
  async function savePassword(e: FormEvent) {
    e.preventDefault(); setPasswordNote(null);
    try {
      await changePassword(session.token, current, next);
      setCurrent(""); setNext("");
      setPasswordNote({ kind: "ok", text: "Password changed. Other devices have been signed out." });
    } catch (err) { setPasswordNote({ kind: "error", text: (err as Error).message }); }
  }

  const shown = name.trim() || session.username;
  return (
    <section className="center account">
      <header className="pagehead"><div><h1>Account</h1><p className="muted">Your profile and password.</p></div></header>

      <ProfilePicture current={avatar} hasPicture={!!user?.avatarUpdatedAt} initial={shown.slice(0, 1).toUpperCase()}
        onUpload={async (file) => { show(await uploadAvatar(session.token, file)); onChanged(); }}
        onRemove={async () => { show(await removeAvatar(session.token)); onChanged(); }} />

      <form className="account-card fx" onSubmit={saveName}>
        <h2>Details</h2>
        <label className="step"><span className="stephead">Username</span><input value={user?.username ?? session.username} disabled /></label>
        <label className="step"><span className="stephead">Display name</span><input value={name} maxLength={50} placeholder={user?.username ?? ""} onChange={(e) => setName(e.target.value)} />
          <span className="muted small">Shown instead of your username. Leave blank to use the username.</span></label>
        <Notice note={nameNote} />
        <div><button className="btn primary" disabled={!user || name.trim() === (user.displayName ?? "")}>Save name</button></div>
      </form>

      <form className="account-card fx" onSubmit={savePassword}>
        <h2>Password</h2>
        <label className="step"><span className="stephead">Current password</span><input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} /></label>
        <label className="step"><span className="stephead">New password</span><input type="password" autoComplete="new-password" minLength={8} maxLength={128} value={next} onChange={(e) => setNext(e.target.value)} />
          <span className="muted small">At least 8 characters.</span></label>
        <Notice note={passwordNote} />
        <div><button className="btn primary" disabled={!current || !next}>Change password</button></div>
      </form>
    </section>
  );
}
