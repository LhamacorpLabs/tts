import { useCallback, useEffect, useState } from "react";
import { AppConfig, QueueStatus, Session, getConfig, getQueue, setUnauthorizedHandler } from "./api";
import { clearSession, consumeCallback, loadSession } from "./session";
import { Icon } from "./ui";
import { usePoll } from "./usePoll";
import Login from "./pages/Login";
import Studio from "./pages/Studio";
import Voices from "./pages/Voices";

type Page = "studio" | "voices";

function Sidebar({ page, setPage, session, onSignOut }: { page: Page; setPage: (p: Page) => void; session: Session; onSignOut: () => void }) {
  const [queue, setQueue] = useState<QueueStatus | null>(null);
  usePoll(async () => setQueue(await getQueue()), 3000);
  const waiting = queue ? queue.queue.available + queue.queue.inFlight : 0;

  return (
    <aside className="sidebar">
      <div className="brand"><span className="mark"><i /><i /><i /><i /><i /></span>Voice Studio</div>
      <nav>
        <button className={`navlink ${page === "studio" ? "active" : ""}`} onClick={() => setPage("studio")}><Icon name="mic" size={18} />Studio</button>
        <button className={`navlink ${page === "voices" ? "active" : ""}`} onClick={() => setPage("voices")}><Icon name="users" size={18} />Voices</button>
      </nav>
      <span className="spacer" />
      <div className="status" role="status">
        {!queue ? <span className="muted">Checking the GPU…</span> : queue.gpu === false ? (
          <><div className="statusline"><span className="dot bad" />GPU offline</div><div className="mono small">jobs will wait</div></>
        ) : (
          <><div className="statusline"><span className="dot good" />GPU online</div>
            <div className="mono small">{queue.loaded ?? "idle"} · {waiting} queued</div></>
        )}
      </div>
      <div className="user">
        <span className="initial" aria-hidden="true">{session.username.slice(0, 1).toUpperCase()}</span>
        <div><div className="name">{session.username}{session.roles.includes("ADMIN") ? " (admin)" : ""}</div>
          <button className="textbtn" onClick={onSignOut}>Sign out</button></div>
      </div>
    </aside>
  );
}

export default function App() {
  const [callback] = useState(() => consumeCallback());
  const [session, setSession] = useState<Session | null>(() => callback.session ?? loadSession());
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [page, setPage] = useState<Page>("studio");
  const [useVoice, setUseVoice] = useState<string | null>(null);
  const [error, setError] = useState("");

  const signOut = useCallback(() => { clearSession(); setSession(null); setConfig(null); }, []);
  useEffect(() => setUnauthorizedHandler(signOut), [signOut]);

  useEffect(() => {
    if (!session) return;
    getConfig().then(setConfig).catch((e) => setError(e.message));
  }, [session]);

  if (!session) return <Login error={callback.failed ? "Sign-in did not complete. Try again." : undefined} />;

  return (
    <div className="app">
      <Sidebar page={page} setPage={setPage} session={session} onSignOut={signOut} />
      <main className="content">
        {error && <p className="error pad" role="alert">{error}</p>}
        {!config ? <p className="muted pad">Loading…</p> : page === "studio"
          ? <Studio config={config} isAdmin={session.roles.includes("ADMIN")} initialVoice={useVoice} />
          : <Voices config={config} onUse={(id) => { setUseVoice(`clone:${id}`); setPage("studio"); }} />}
      </main>
    </div>
  );
}
