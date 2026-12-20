// Calls to the shared auth service itself (not the TTS backend).
export function authUrl(): string {
  const base = (window as unknown as { APP_CONFIG?: { authUrl?: string } }).APP_CONFIG?.authUrl ?? "https://auth.lhamacorp.com";
  return base.replace(/\/+$/, "");
}

/** Emails the signed-in user a new verification link. auth-service allows one a minute and answers 400 otherwise. */
export async function resendVerification(token: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`${authUrl()}/api/resend-verification`, { method: "POST", headers: { Authorization: `Bearer ${token}` } });
  } catch { throw new Error("Could not reach the sign-in service. Try again in a moment."); }
  if (res.ok) return;
  let detail = "";
  try { const d = await res.json(); detail = String(d.message ?? d.error ?? d.detail ?? ""); } catch { /* not JSON */ }
  throw new Error(detail || `Could not send the email (${res.status}).`);
}

// --- account (profile) ---------------------------------------------------------------------------------------

export type AuthUser = { id: string; username: string; email: string | null; displayName: string | null;
  emailVerified: boolean; pendingEmail: string | null; avatarUpdatedAt: string | null };

async function authFetch<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try { res = await fetch(`${authUrl()}${path}`, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } }); }
  catch { throw new Error("Could not reach the sign-in service. Try again in a moment."); }
  if (!res.ok) {
    let detail = "";
    try { const d = await res.json(); detail = String(d.message ?? d.error ?? d.detail ?? ""); } catch { /* not JSON */ }
    throw new Error(detail || (res.status === 413 ? "That picture is larger than 1 MB." : `Request failed (${res.status}).`));
  }
  return (res.status === 204 ? undefined : await res.json().catch(() => undefined)) as T;
}

export const getAuthUser = (token: string) => authFetch<AuthUser>(token, "/api/users/current");
export const uploadAvatar = (token: string, file: File) => {
  const body = new FormData(); body.append("file", file);
  return authFetch<AuthUser>(token, "/api/users/current/avatar", { method: "PUT", body });
};
export const removeAvatar = (token: string) => authFetch<AuthUser>(token, "/api/users/current/avatar", { method: "DELETE" });
/** Display name and/or email. Needs the current password; a new email only becomes active after its link is clicked. */
export const updateProfile = (token: string, body: { currentPassword: string; displayName?: string; email?: string }) =>
  authFetch<unknown>(token, "/api/users/update-profile", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
