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
