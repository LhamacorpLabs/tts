import { redirectToLogin } from "../session";
import { Mark } from "../ui";

// Sign-in itself happens on the shared login page; it sends the browser back here with the session attached.
export default function Login({ error }: { error?: string }) {
  return (
    <div className="login-wrap">
      <div className="login">
        <Mark size={44} />
        <h1>Welcome back to TTS Studio</h1>
        <p className="muted">Sign in with your account to turn text into natural speech.</p>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="btn primary wide" onClick={redirectToLogin}>Sign in</button>
        <p className="muted small center-text">You will be redirected to the shared sign-in page.</p>
      </div>
    </div>
  );
}
