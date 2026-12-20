import { useEffect } from "react";
import { Mark } from "../ui";
import { useBackendDown } from "../useBackendDown";

/** Full-page screen for when the backend is down and the app cannot start. Retries by itself and reloads the data when it is back. */
export function UnavailablePage({ onBack }: { onBack: () => void }) {
  const { down, nextIn, retryNow } = useBackendDown();
  // The first call that failed is not repeated by the probe, so tell the parent as soon as the backend answers again.
  useEffect(() => { if (!down) onBack(); }, [down, onBack]);
  return (
    <main className="nf">
      <a className="nf-brand" href="/"><Mark size={26} />TTS Studio</a>
      <div className="nf-card" role="status">
        <div className="nf-wave" aria-hidden="true">
          <span className="nf-glyph">{[28, 52, 80, 52, 28, 52, 80, 52, 28].map((h, i) => <i key={i} style={{ height: h, animationDelay: `${-120 * i}ms` }} />)}</span>
        </div>
        <div className="nf-code mono">Back in a moment</div>
        <div>
          <h1>We’re updating TTS Studio</h1>
          <p className="muted">A new version is being rolled out. Your jobs and audio are safe, and this page reconnects on its own.</p>
        </div>
        <div className="nf-path mono"><b className="pulse">●</b> Reconnecting · next try in {nextIn}s</div>
        <div className="nf-acts"><button className="btn primary" onClick={retryNow}>Try now</button></div>
      </div>
    </main>
  );
}

/** Slim bar for when the backend drops while the app is already open. Disappears when it is back. */
export function ConnectionBanner() {
  const { down, nextIn, retryNow } = useBackendDown();
  if (!down) return null;
  return (
    <div className="update conn" role="status">
      <span className="dot" />
      <span className="grow"><b>Connection lost.</b> <span className="update-more">TTS Studio is restarting. Retrying in {nextIn}s. Nothing is lost.</span></span>
      <button className="btn" onClick={retryNow}>Retry now</button>
    </div>
  );
}
