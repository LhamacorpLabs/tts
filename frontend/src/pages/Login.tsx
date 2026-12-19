import { redirectToLogin } from "../session";

// Sign-in itself happens on the shared login page; it sends the browser back here with the session attached.
export default function Login({ error }: { error?: string }) {
  return (
    <div className="card login">
      <h1>Voice Studio</h1>
      <p className="muted">Sign in with your account to generate speech.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary" onClick={redirectToLogin}>Sign in</button>
    </div>
  );
}
