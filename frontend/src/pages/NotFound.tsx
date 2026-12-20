import { useEffect } from "react";
import { Mark } from "../ui";

// Bar heights (px) that spell 4 · 0 · 4 as a waveform; the speech then cuts out into a flat line.
const GLYPHS = [[36, 64, 96, 120, 60, 120], [60, 100, 116, 100, 60], [36, 64, 96, 120, 60, 120]];

/** Shown for any address the app does not know. It needs no session, so signed-out visitors get it too. */
export default function NotFound() {
  useEffect(() => {
    const before = document.title;
    document.title = "Page not found · TTS Studio";
    return () => { document.title = before; };
  }, []);

  let i = 0;
  return (
    <main className="nf">
      <a className="nf-brand" href="/"><Mark size={26} />TTS Studio</a>
      <div className="nf-card">
        <div className="nf-wave" role="img" aria-label="404">
          {GLYPHS.map((g, n) => (
            <span className="nf-glyph" key={n} aria-hidden="true">
              {g.map((h) => <i key={i} style={{ height: h, animationDelay: `${-90 * i++}ms` }} />)}
            </span>
          ))}
          <span className="nf-flat" aria-hidden="true"><i /><i /><i /><i /></span>
        </div>
        <div className="nf-code mono">Error 404</div>
        <div>
          <h1>This page went silent</h1>
          <p className="muted">We couldn’t find anything at this address. It may have been moved, deleted, or the link is mistyped.</p>
        </div>
        <div className="nf-path mono" title={window.location.pathname}><b>/</b>{window.location.pathname.replace(/^\/+/, "")}</div>
        <div className="nf-acts">
          <a className="btn primary" href="/">Back to Studio</a>
          {window.history.length > 1 && <button className="btn" onClick={() => window.history.back()}>Go back</button>}
        </div>
      </div>
    </main>
  );
}
