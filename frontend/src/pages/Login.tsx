import { redirectToLogin } from "../session";
import { Mark } from "../ui";

const BARS = [30, 64, 104, 140, 92, 120, 58, 84, 40, 18];

// Sign-in itself happens on the shared login page; it sends the browser back here with the session attached.
export default function Login({ error }: { error?: string }) {
  return (
    <div className="signin">
      <section className="signin-brand">
        <div className="signin-logo"><Mark size={34} /><b>TTS Studio</b></div>
        <div className="signin-pitch">
          <div className="signin-wave" aria-hidden="true">{BARS.map((h, i) => <i key={i} style={{ height: h }} />)}</div>
          <h2>Natural speech, generated on your own hardware.</h2>
          <p className="muted">Pick a voice or clone your own, type your text and get audio back. Everything runs on your GPUs.</p>
        </div>
        <span className="muted small">Self-hosted · Open source</span>
      </section>
      <main className="signin-card">
        <div className="login">
          <h1>Welcome back to TTS Studio</h1>
          <p className="muted">Sign in with your account to turn text into natural speech.</p>
          {error && <p className="error" role="alert">{error}</p>}
          <button className="btn primary wide" onClick={redirectToLogin}>Sign in</button>
          <p className="muted small center-text">You will be redirected to the shared sign-in page.</p>
        </div>
      </main>
    </div>
  );
}
