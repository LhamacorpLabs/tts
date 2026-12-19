import { useCallback, useEffect, useState } from "react";
import { AppConfig, Session, getConfig, setUnauthorizedHandler } from "./api";
import { clearSession, consumeCallback, loadSession } from "./session";
import Login from "./pages/Login";
import Studio from "./pages/Studio";
import Voices from "./pages/Voices";

type Page = "studio" | "voices";

export default function App() {
  const [callback] = useState(() => consumeCallback());
  const [session, setSession] = useState<Session | null>(() => callback.session ?? loadSession());
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [page, setPage] = useState<Page>("studio");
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
      <header className="topbar">
        <strong className="brand">Voice Studio</strong>
        <nav>
          <button className={page === "studio" ? "active" : ""} onClick={() => setPage("studio")}>Studio</button>
          <button className={page === "voices" ? "active" : ""} onClick={() => setPage("voices")}>Voices</button>
        </nav>
        <span className="spacer" />
        <span className="muted">{session.username}{session.roles.includes("ADMIN") ? " (admin)" : ""}</span>
        <button onClick={signOut}>Sign out</button>
      </header>
      <main>
        {error && <p className="error" role="alert">{error}</p>}
        {!config ? <p className="muted">Loading…</p> : page === "studio"
          ? <Studio config={config} isAdmin={session.roles.includes("ADMIN")} />
          : <Voices config={config} />}
      </main>
    </div>
  );
}
