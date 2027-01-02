import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useFocusRecovery, useMenu } from "./a11y";
import { AppConfig, QueueStatus, Session, getConfig, getMe, getQueue, isBackendDown, setUnauthorizedHandler } from "./api";
import StorageMeter from "./components/StorageMeter";
import { useProfile } from "./avatar";
import { CALLBACK_PATH, clearSession, consumeCallback, loadSession } from "./session";
import { Icon, Mark } from "./ui";
import { usePoll } from "./usePoll";
import { reloadStorage, resetStorage, useStorage } from "./storageStore";
import { Theme, applyTheme, loadTheme } from "./theme";
import Login from "./pages/Login";
import LocalAccount from "./pages/LocalAccount";
import Users from "./pages/Users";
import WorkerSetup from "./pages/WorkerSetup";
import { signOut as endSession } from "./localApi";
import { Mode, useMode } from "./mode";
import Music from "./pages/Music";
import Studio from "./pages/Studio";
import Voices from "./pages/Voices";
import Workers from "./pages/Workers";
import Analytics from "./pages/Analytics";
import VerifyEmail from "./pages/VerifyEmail";
import UpdateBanner from "./components/UpdateBanner";
import { ConnectionBanner, UnavailablePage } from "./components/Unavailable";
import Account from "./pages/Account";
import SharePage, { shareTokenFromPath } from "./pages/SharePage";
import NotFound from "./pages/NotFound";

type Page = "studio" | "music" | "voices" | "library" | "gpus" | "analytics" | "users" | "account";

// The current page lives in the URL path so a refresh (or a shared link) stays on it.
const TITLES: Record<Page, string> = { studio: "Studio", music: "Music", voices: "Voices", library: "Library", gpus: "GPU workers", analytics: "Analytics", users: "Users", account: "Account" };
const segment = (path: string) => path.replace(/^\/+|\/+$/g, "");
const isSubPage = (p: string): p is Page => p !== "studio" && Object.keys(TITLES).includes(p);
const pageFromPath = (path = window.location.pathname): Page => {
  const p = segment(path);
  return isSubPage(p) ? p : "studio";
};
const isKnownPath = (path: string) =>
  segment(path) === "" || isSubPage(segment(path)) || path === CALLBACK_PATH || shareTokenFromPath(path) !== null;
const isStaff = (s: Session) => s.roles.includes("ADMIN") || s.roles.includes("MODERATOR");
const pathFor = (p: Page) => (p === "studio" ? "/" : `/${p}`);

function UserMenu({ shownName, avatar, admin, onAccount, onSignOut }: { shownName: string; avatar: string | null; admin: boolean; onAccount: () => void; onSignOut: () => void }) {
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useState<Theme>(loadTheme);
  const flip = () => { const next = theme === "light" ? "dark" : "light"; applyTheme(next); setTheme(next); };
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useMenu(open, setOpen, root, trigger);
  const pick = (action: () => void) => () => { setOpen(false); trigger.current?.focus(); action(); };
  return (
    <div className="user" ref={root}>
      <button ref={trigger} className="me" onKeyDown={(e) => { if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setOpen(true); } }} aria-haspopup="menu" aria-expanded={open} aria-label={`Account menu for ${shownName}`} onClick={() => setOpen((v) => !v)}>
        <span className="initial" aria-hidden="true">{avatar ? <img src={avatar} alt="" /> : shownName.slice(0, 1).toUpperCase()}</span>
        <span className="who-me"><span className="name">{shownName}</span><small>{admin ? "Admin" : "Member"}</small></span>
        <Icon name="chevron" size={14} />
      </button>
      {open && (
        <div className="menu usermenu" role="menu" aria-label="Account">
          <button type="button" role="menuitem" onClick={pick(onAccount)}><Icon name="user" />Account settings</button>
          <button type="button" role="menuitem" onClick={pick(flip)}><Icon name="spark" />{theme === "light" ? "Dark theme" : "Light theme"}</button>
          <hr />
          <button type="button" role="menuitem" onClick={pick(onSignOut)}><Icon name="logout" />Sign out</button>
        </div>
      )}
    </div>
  );
}

const COLLAPSED_KEY = "tts.sidebarCollapsed";
function loadCollapsed(): boolean {
  try { return localStorage.getItem(COLLAPSED_KEY) === "true"; } catch { return false; }
}

function Sidebar({ page, setPage, session, onSignOut, profileVersion, mode, music }: { page: Page; setPage: (p: Page) => void; session: Session; onSignOut: () => void; profileVersion: number; mode: Mode; music: boolean }) {
  const [queue, setQueue] = useState<QueueStatus | null>(null);
  usePoll(async () => setQueue(await getQueue()), 5000);
  const storage = useStorage();
  usePoll(reloadStorage, 15000);
  const [collapsed, setCollapsed] = useState(loadCollapsed);
  useEffect(() => { try { localStorage.setItem(COLLAPSED_KEY, String(collapsed)); } catch { /* storage unavailable */ } }, [collapsed]);
  const tip = (label: string) => (collapsed ? label : undefined);   // the words are hidden, so say them on hover
  const toggle = collapsed ? "Expand sidebar" : "Collapse sidebar";
  const waiting = queue ? queue.queue.available + queue.queue.inFlight : 0;

  const { avatar, displayName } = useProfile(session.token, profileVersion, mode);
  const shownName = displayName ?? session.username;
  const online = !!queue && queue.gpu !== false;
  const canManageGpus = isStaff(session);
  const fleet = queue?.workers && queue.workers.total > 1 ? queue.workers : null;
  const busy = queue ? Math.round((queue.queue.inFlight / Math.max(waiting, 1)) * 100) : 0;

  return (
    <aside className={`sidebar${collapsed ? " collapsed" : ""}`}>
      <div className="side-head">
        <a className="brand" href="/" aria-label="TTS Studio home" onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); setPage("studio"); }}><Mark /><span><b>TTS Studio<em className="beta" title="Beta: still in development, some features may change or be missing">Beta</em></b><small>Text to speech</small></span></a>
        <button type="button" className="icon-btn side-toggle" aria-label={toggle} title={toggle} onClick={() => setCollapsed((c) => !c)}>
          <Icon name="sidebar" size={18} />
        </button>
      </div>
      <nav aria-label="Main">
        <button className={`navlink ${page === "studio" ? "active" : ""}`} title={tip("Studio")} onClick={() => setPage("studio")}>
          <Icon name="mic" size={18} /><span className="navtext">Studio</span>{waiting > 0 && <span className="badge mono" aria-hidden="true">{waiting}</span>}</button>
        {music && <button className={`navlink ${page === "music" ? "active" : ""}`} title={tip("Music")} onClick={() => setPage("music")}><Icon name="music" size={18} /><span className="navtext">Music</span></button>}
        <button className={`navlink ${page === "voices" || page === "library" ? "active" : ""}`} title={tip("Voices")} onClick={() => setPage("voices")}><Icon name="users" size={18} /><span className="navtext">Voices</span></button>
        {canManageGpus && <div className="navlabel admin">Admin</div>}
        {canManageGpus && <button className={`navlink ${page === "analytics" ? "active" : ""}`} title={tip("Analytics")} onClick={() => setPage("analytics")}><Icon name="chart" size={18} /><span className="navtext">Analytics</span></button>}
        {canManageGpus && <button className={`navlink ${page === "gpus" ? "active" : ""}`} title={tip("GPUs")} onClick={() => setPage("gpus")}><Icon name="server" size={18} /><span className="navtext">GPUs</span></button>}
        {mode === "standalone" && session.roles.includes("ADMIN") && <button className={`navlink ${page === "users" ? "active" : ""}`} title={tip("Users")} onClick={() => setPage("users")}><Icon name="user" size={18} /><span className="navtext">Users</span></button>}
      </nav>
      <span className="spacer" />
      <div className="status" title={tip(!queue ? "Checking the GPU" : online ? `GPU online · ${waiting} waiting` : "GPU offline")}>
        <div role="status">
        {!queue ? <span className="muted">Checking the GPU…</span> : (
          <>
            <div className="statusline"><span className={`dot ${online ? "good live" : "bad"}`} />{!online ? "GPU offline" : fleet
              ? <><span className="lg">{fleet.online} of {fleet.total} GPUs online</span><span className="sm">{fleet.online}/{fleet.total} GPUs</span></>
              : "GPU online"}</div>
            {online ? (
              <>
                <div className="qrow"><span>Queue</span><span className="mono">{waiting} waiting</span></div>
                <div className="qbar" aria-hidden="true"><i style={{ width: `${waiting ? Math.max(busy, 8) : 0}%` }} /></div>
              </>
            ) : <div className="qrow"><span>Jobs will wait</span></div>}
          </>
        )}
      </div>
        <StorageMeter storage={storage} variant="side" />
      </div>
      <UserMenu shownName={shownName} avatar={avatar} admin={session.roles.includes("ADMIN")} onAccount={() => setPage("account")} onSignOut={onSignOut} />
    </aside>
  );
}

// A share link (/s/<token>) is for people who have no account, so it never touches the sign-in flow.
export default function App() {
  useFocusRecovery();
  const [path, setPath] = useState(() => window.location.pathname);
  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  if (!isKnownPath(path)) return <NotFound />;
  const shareToken = shareTokenFromPath(path);
  return shareToken ? <SharePage token={shareToken} /> : <Signed />;
}

function Signed() {
  const { mode, needsSetup, setupDone } = useMode();
  const [connectWorker, setConnectWorker] = useState(false);   // the step after creating the first admin
  const workerStepDone = useCallback(() => setConnectWorker(false), []);
  const [callback] = useState(() => consumeCallback());
  const [session, setSession] = useState<Session | null>(() => callback.session ?? loadSession());
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [page, setPageState] = useState<Page>(() => pageFromPath());
  const [useVoice, setUseVoice] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [verified, setVerified] = useState<boolean | null>(null);
  const [profileVersion, setProfileVersion] = useState(0);

  const main = useRef<HTMLElement>(null);
  const lastPage = useRef(page);
  // A new page gets the tab title and, unless the person is already working inside it, the focus.
  useLayoutEffect(() => {
    document.title = `${TITLES[page]} · TTS Studio`;
    if (lastPage.current === page) return;
    lastPage.current = page;
    if (!main.current?.contains(document.activeElement)) main.current?.focus({ preventScroll: true });
  }, [page]);

  const setPage = useCallback((p: Page) => {
    if (window.location.pathname !== pathFor(p)) window.history.pushState(null, "", pathFor(p));
    setPageState(p);
  }, []);
  useEffect(() => {
    const onPop = () => setPageState(pageFromPath());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const forget = useCallback(() => { clearSession(); resetStorage(); setSession(null); setConfig(null); setVerified(null); }, []);
  useEffect(() => setUnauthorizedHandler(forget), [forget]);
  // In standalone mode the server keeps the session, so signing out ends it there too.
  const signOut = useCallback(() => {
    if (mode === "standalone" && session) void endSession(session.token).catch(() => { /* it expires by itself */ });
    forget();
  }, [mode, session, forget]);

  // Only users with a verified email may use the app, so find out first.
  const checkVerified = useCallback(async () => {
    try { const ok = (await getMe()).email_verified; setVerified(ok); setError(""); return ok; }
    catch (e) { setError((e as Error).message); return false; }
  }, []);
  useEffect(() => { if (session) void checkVerified(); }, [session, checkVerified]);

  useEffect(() => {
    if (!session || !verified) return;
    getConfig().then(setConfig).catch((e) => setError(e.message));
  }, [session, verified]);

  if (mode === null) return <p className="muted pad" role="status">Loading…</p>;
  if (!session) return <Login mode={mode} needsSetup={needsSetup} onSignedIn={(s) => { if (needsSetup) setConnectWorker(true); setupDone(); setSession(s); }} error={callback.failed ? "Sign-in did not complete. Try again." : undefined} />;

  if (verified === false) return <VerifyEmail session={session} onCheck={checkVerified} onSignOut={signOut} />;
  if (connectWorker) return <WorkerSetup onDone={workerStepDone} />;
  if (verified === null && isBackendDown()) return <UnavailablePage onBack={checkVerified} />;
  if (verified === null) return <p className="muted pad" role={error ? "alert" : "status"}>{error || "Loading…"}</p>;

  return (
    <div className="app">
      <a className="skip" href="#main" onClick={(e) => { e.preventDefault(); main.current?.focus(); }}>Skip to content</a>
      <Sidebar page={page} setPage={setPage} session={session} onSignOut={signOut} profileVersion={profileVersion} mode={mode} music={!!config?.music} />
      <main id="main" ref={main} tabIndex={-1} className="content">
        <ConnectionBanner />
        <UpdateBanner />
        {error && !isBackendDown() && <p className="error pad" role="alert">{error}</p>}
        {!config ? <p className="muted pad">Loading…</p> : page === "studio"
          ? <Studio config={config} isAdmin={session.roles.includes("ADMIN")} initialVoice={useVoice} />
          : page === "music" ? (config.music ? <Music config={config} limits={config.music} /> : <Studio config={config} isAdmin={session.roles.includes("ADMIN")} initialVoice={useVoice} />)
          : page === "account" && mode === "standalone" ? <LocalAccount session={session} onChanged={() => setProfileVersion((v) => v + 1)} />
          : page === "account" ? <Account session={session} onChanged={() => setProfileVersion((v) => v + 1)} />
          : page === "users" && mode === "standalone" && session.roles.includes("ADMIN") ? <Users session={session} />
          : page === "gpus" && isStaff(session) ? <Workers music={!!config.music} />
          : page === "analytics" && isStaff(session) ? <Analytics isAdmin={session.roles.includes("ADMIN")} />
          : <Voices config={config} tab={page === "library" ? "library" : "mine"} onTab={(t) => setPage(t === "library" ? "library" : "voices")} onUse={(id) => { setUseVoice(`clone:${id}`); setPage("studio"); }} />}
      </main>
    </div>
  );
}
