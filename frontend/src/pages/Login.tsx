import { FormEvent, useState } from "react";
import { Session } from "../api";
import { setUp, signIn } from "../localApi";
import type { Mode } from "../mode";
import { redirectToLogin, saveSession } from "../session";
import { Mark } from "../ui";

const BARS = [18, 30, 46, 66, 42, 78, 100, 70, 88, 52, 94, 64, 40, 58, 34, 22];   // % of the waveform height

function PasswordForm({ onSignedIn }: { onSignedIn: (s: Session) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError("");
    try {
      const session = await signIn(username, password);
      saveSession(session); onSignedIn(session);
    } catch (err) { setError((err as Error).message); setBusy(false); }
  }
  return (
    <form onSubmit={submit}>
      <label>Username<input autoComplete="username" autoCapitalize="none" required value={username} onChange={(e) => setUsername(e.target.value)} /></label>
      <label>Password<input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="btn primary wide" disabled={busy}>Sign in</button>
      <p className="muted small center-text">Forgot your password? Ask your admin to reset it.</p>
    </form>
  );
}

// The first visit to a standalone install: create the admin, proving access to the server with the code from its logs.
function SetupForm({ onSignedIn }: { onSignedIn: (s: Session) => void }) {
  const [code, setCode] = useState("");
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault(); setError("");
    if (password !== again) return setError("The passwords do not match.");
    setBusy(true);
    try {
      const session = await setUp({ code, username, password });
      saveSession(session); onSignedIn(session);
    } catch (err) { setError((err as Error).message); setBusy(false); }
  }
  return (
    <form onSubmit={submit}>
      <label>Setup code<input autoComplete="off" autoCapitalize="none" spellCheck={false} required value={code} onChange={(e) => setCode(e.target.value)} /></label>
      <p className="muted small">Printed in the backend's logs: <span className="mono">docker compose logs tts-backend</span></p>
      <label>Username<input autoComplete="username" autoCapitalize="none" minLength={2} maxLength={32} required value={username} onChange={(e) => setUsername(e.target.value)} /></label>
      <label>Password<input type="password" autoComplete="new-password" minLength={8} maxLength={128} required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
      <label>Repeat password<input type="password" autoComplete="new-password" required value={again} onChange={(e) => setAgain(e.target.value)} /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="btn primary wide" disabled={busy}>Create admin</button>
    </form>
  );
}

export default function Login({ error, mode, needsSetup, onSignedIn }: { error?: string; mode: Mode; needsSetup: boolean; onSignedIn: (s: Session) => void }) {
  return (
    <div className="signin">
      <header className="signin-logo"><Mark size={32} /><b>TTS Studio</b></header>
      <main className="signin-main">
        <h1>{needsSetup ? "Set up TTS Studio" : <>Give your words<br />a <em>voice.</em></>}</h1>
        <p className="signin-lead">{needsSetup ? "Create the admin account. You can add other people afterwards." : "Type your text, pick a voice or clone your own, and get audio back."}</p>
        <div className="signin-wave" aria-hidden="true">{BARS.map((h, i) => <i key={i} style={{ height: `${h}%`, animationDelay: `${i * -0.11}s` }} />)}</div>
        <div className="signin-stage">
          <img className="peek left" src="/monsters/blinky.svg" alt="" />
          <img className="peek right" src="/monsters/grizzhorn.svg" alt="" />
          <div className="login">
            {needsSetup ? <SetupForm onSignedIn={onSignedIn} /> : mode === "standalone" ? <PasswordForm onSignedIn={onSignedIn} /> : <>
              {error && <p className="error" role="alert">{error}</p>}
              <button className="btn primary wide" onClick={redirectToLogin}>Sign in</button>
            </>}
          </div>
        </div>
        {!needsSetup && <ul className="signin-tags"><li>Preset voices</li><li>Voice cloning</li><li>Runs on your GPUs</li></ul>}
      </main>
      <footer className="muted small">Self-hosted · Open source</footer>
    </div>
  );
}
