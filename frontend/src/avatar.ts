import { useEffect, useState } from "react";

// The profile picture lives in the shared auth service. It needs the bearer token, so it is fetched and
// turned into a blob URL rather than used as a bare <img src>.
function authUrl(): string {
  const base = (window as unknown as { APP_CONFIG?: { authUrl?: string } }).APP_CONFIG?.authUrl ?? "https://auth.lhamacorp.com";
  return base.replace(/\/+$/, "");
}

async function fetchAvatar(token: string): Promise<Blob | null> {
  const headers = { Authorization: `Bearer ${token}` };
  const me = await fetch(`${authUrl()}/api/users/current`, { headers });
  if (!me.ok) return null;
  const user = (await me.json()) as { id: string; avatarUpdatedAt: string | null };
  if (!user.avatarUpdatedAt) return null;
  const res = await fetch(`${authUrl()}/api/users/${encodeURIComponent(user.id)}/avatar`, { headers });
  return res.ok ? res.blob() : null;
}

/** Blob URL of the signed-in user's picture, or null when they have none (or it can't be loaded). */
export function useAvatar(token: string): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let revoked = false, made: string | null = null;
    fetchAvatar(token).then((blob) => {
      if (revoked || !blob) return;
      made = URL.createObjectURL(blob);
      setUrl(made);
    }).catch(() => { /* fall back to the initial */ });
    return () => { revoked = true; if (made) URL.revokeObjectURL(made); setUrl(null); };
  }, [token]);
  return url;
}
