import { useState } from "react";
import { Session } from "../api";
import { resendVerification } from "../authApi";
import { Icon, Mark } from "../ui";
import { usePoll } from "../usePoll";

// Shown instead of the app while auth-service says the user's email is not verified. The real pages are
// locked server-side too (403 email_not_verified), so this is only the way out.
export default function VerifyEmail({ session, onCheck, onSignOut }: { session: Session; onCheck: () => Promise<boolean>; onSignOut: () => void }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  async function resend() {
    setBusy(true); setNote(null);
    try { await resendVerification(session.token); setNote({ kind: "ok", text: "A new link is on its way. It can take a minute to arrive." }); }
    catch (e) { setNote({ kind: "error", text: (e as Error).message }); }
    finally { setBusy(false); }
  }
  async function check() {
    setBusy(true); setNote(null);
    // On success the app swaps this screen for Studio, so only a failed check needs a message.
    if (!(await onCheck())) setNote({ kind: "error", text: "Your email is not verified yet. Click the link in the email, then try again." });
    setBusy(false);
  }

  usePoll(async () => { await onCheck(); }, 5000);   // the person clicks the link in another tab; let them in as soon as it counts

  return (
    <div className="verify-page">
      <div className="verify-brand"><Mark /><span>TTS Studio</span></div>
      <main className="verify" aria-labelledby="verify-title">
        <span className="verify-icon"><Icon name="mail" size={26} /></span>
        <div>
          <h1 id="verify-title">Verify your email to get started</h1>
          <p className="soft">TTS Studio is available once your email address is confirmed. We sent a confirmation link to the email address on your account.</p>
        </div>
        <ol className="steps">
          <li><span>1</span>Open the email from the sign-in service. Check spam if you do not see it.</li>
          <li><span>2</span>Click the confirmation link.</li>
          <li><span>3</span>Come back here. This page notices by itself.</li>
        </ol>
        <p className="verify-wait" role="status"><Icon name="clock" size={15} />Waiting for the confirmation…</p>
        {note && <p className={`note ${note.kind}`} role={note.kind === "error" ? "alert" : "status"}>{note.text}</p>}
        <div className="verify-actions">
          <button className="btn primary wide" onClick={check} disabled={busy}>I have verified, continue</button>
          <button className="btn wide" onClick={resend} disabled={busy}>Resend verification email</button>
        </div>
        <p className="muted small center-text">Signed in as {session.username}. Wrong account? <button className="textbtn underline" onClick={onSignOut}>Sign out</button> and use a different one.</p>
      </main>
    </div>
  );
}
