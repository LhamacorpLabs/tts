import { Session, setToken } from "./api";

const KEY = "tts.session";

// The token lives in localStorage so a page reload keeps you signed in. Anyone with access to this browser
// profile can use it until it expires; "Sign out" removes it.
export function loadSession(now = Date.now()): Session | null {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "null") as Session | null;
    if (!s?.token || (s.expires && Date.parse(s.expires) <= now)) { localStorage.removeItem(KEY); return null; }
    setToken(s.token);
    return s;
  } catch { return null; }
}
export function saveSession(s: Session) {
  setToken(s.token);
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private mode */ }
}
export function clearSession() {
  setToken(null);
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
}

// --- shared login page ------------------------------------------------------------------------------------

export const CALLBACK_PATH = "/auth/callback";

function loginUrl(): string {
  const base = (window as unknown as { APP_CONFIG?: { loginUrl?: string } }).APP_CONFIG?.loginUrl ?? "https://login.lhamacorp.com";
  return base.replace(/\/+$/, "");
}

/** Send the browser to the login page; it returns to /auth/callback with the session in the URL fragment.
 *  `require_email=1` makes the registration form there demand an email: without a verified one the app is locked. */
export function redirectToLogin() {
  const back = encodeURIComponent(`${window.location.origin}${CALLBACK_PATH}`);
  window.location.href = `${loginUrl()}/login?redirect=${back}&require_email=1`;
}

/** If this page load is the return from the login page, store the session and tidy the URL. */
export function consumeCallback(): { session: Session | null; failed: boolean } {
  if (window.location.pathname !== CALLBACK_PATH) return { session: null, failed: false };
  const params = new URLSearchParams(window.location.hash.slice(1));
  const token = params.get("token"), username = params.get("username");
  window.history.replaceState(null, "", "/");
  if (!token || !username) return { session: null, failed: true };
  const session: Session = { token, username, expires: params.get("expires") ?? "",
    roles: (params.get("roles") ?? "").split(",").filter(Boolean) };
  saveSession(session);
  return { session, failed: false };
}
