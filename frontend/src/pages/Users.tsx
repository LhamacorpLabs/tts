import { FormEvent, useCallback, useEffect, useState } from "react";
import { Session } from "../api";
import { Note, Notice } from "../components/ProfilePicture";
import { ManagedUser, ROLES, Role, createUser, getUsers, updateUser } from "../localApi";

function UserRow({ user, self, onChange }: { user: ManagedUser; self: boolean; onChange: (body: Parameters<typeof updateUser>[2], done: string) => Promise<boolean> }) {
  const [password, setPassword] = useState<string | null>(null);   // null: the reset field is closed
  async function reset(e: FormEvent) {
    e.preventDefault();
    if (await onChange({ password: password! }, `Password of ${user.username} changed.`)) setPassword(null);
  }
  return (
    <li className="account-card userrow" aria-label={user.username}>
      <div className="userrow-head">
        <div><strong>{user.display_name ?? user.username}</strong> <span className="muted small">{user.username}{self ? " (you)" : ""}</span></div>
        {user.disabled && <span className="tag bad">Disabled</span>}
      </div>
      <div className="btnline">
        <select aria-label={`Role of ${user.username}`} value={user.role} disabled={self}
          onChange={(e) => onChange({ role: e.target.value as Role }, `Role of ${user.username} changed.`)}>
          {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
        {!self && <button type="button" className="btn" onClick={() => setPassword(password === null ? "" : null)}>Reset password</button>}
        {!self && <button type="button" className="btn" onClick={() => onChange({ disabled: !user.disabled }, `${user.username} ${user.disabled ? "enabled" : "disabled"}.`)}>
          {user.disabled ? "Enable" : "Disable"}</button>}
      </div>
      {password !== null && (
        <form className="btnline" onSubmit={reset}>
          <input type="password" autoComplete="new-password" aria-label={`New password for ${user.username}`} placeholder="New password" minLength={8} maxLength={128} required value={password} onChange={(e) => setPassword(e.target.value)} />
          <button className="btn primary">Set password</button>
        </form>
      )}
    </li>
  );
}

// Standalone mode only, admins only. Accounts are disabled, not deleted, so their audio keeps an owner.
export default function Users({ session }: { session: Session }) {
  const [users, setUsers] = useState<ManagedUser[] | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<Role>("USER");
  const [note, setNote] = useState<Note>(null);

  const refresh = useCallback(async () => setUsers(await getUsers(session.token)), [session.token]);
  useEffect(() => { refresh().catch((e) => setNote({ kind: "error", text: (e as Error).message })); }, [refresh]);

  async function run(action: () => Promise<unknown>, done: string) {
    setNote(null);
    try { await action(); await refresh(); setNote({ kind: "ok", text: done }); return true; }
    catch (e) { setNote({ kind: "error", text: (e as Error).message }); return false; }
  }
  async function add(e: FormEvent) {
    e.preventDefault();
    if (await run(() => createUser(session.token, { username, password, role }), `${username} added.`)) { setUsername(""); setPassword(""); setRole("USER"); }
  }

  return (
    <section className="center account">
      <header className="pagehead"><div><h1>Users</h1><p className="muted">Only admins can add people. Give them their password, and they can change it under Account settings.</p></div></header>
      <Notice note={note} />
      <form className="account-card fx" onSubmit={add}>
        <h2>Add a user</h2>
        <label className="step"><span className="stephead">Username</span><input autoComplete="off" minLength={2} maxLength={32} required value={username} onChange={(e) => setUsername(e.target.value)} /></label>
        <label className="step"><span className="stephead">Password</span><input type="password" autoComplete="new-password" minLength={8} maxLength={128} required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        <label className="step"><span className="stephead">Role</span><select value={role} onChange={(e) => setRole(e.target.value as Role)}>{ROLES.map((r) => <option key={r} value={r}>{r}</option>)}</select></label>
        <div><button className="btn primary">Add user</button></div>
      </form>
      <ul className="userlist">
        {users?.map((u) => <UserRow key={u.id} user={u} self={u.username === session.username} onChange={(body, done) => run(() => updateUser(session.token, u.id, body), done)} />)}
      </ul>
    </section>
  );
}
