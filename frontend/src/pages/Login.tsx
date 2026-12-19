import { redirectToLogin } from "../session";

// Sign-in itself happens on the shared login page; it sends the browser back here with the session attached.
export default function Login({ error }: { error?: string }) {
  return (
    <div className="login-wrap">
      <div className="login">
        <div className="brand"><span className="mark"><i /><i /><i /><i /><i /></span>Voice Studio</div>
        <h1>Welcome back</h1>
        <p className="muted">Sign in with your account to generate speech.</p>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="btn primary wide" onClick={redirectToLogin}>Sign in</button>
      </div>
    </div>
  );
}
