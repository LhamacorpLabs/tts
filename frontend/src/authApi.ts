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
