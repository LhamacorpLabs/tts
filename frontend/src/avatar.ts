import { useEffect, useState } from "react";
import { authUrl } from "./authApi";

// The profile picture lives in the shared auth service. It needs the bearer token, so it is fetched and
// turned into a blob URL rather than used as a bare <img src>.

type Profile = { displayName: string | null; avatar: Blob | null };

async function fetchProfile(token: string): Promise<Profile | null> {
  const headers = { Authorization: `Bearer ${token}` };
  const me = await fetch(`${authUrl()}/api/users/current`, { headers });
  if (!me.ok) return null;
  const user = (await me.json()) as { id: string; displayName?: string | null; avatarUpdatedAt: string | null };
  const displayName = user.displayName?.trim() || null;
  if (!user.avatarUpdatedAt) return { displayName, avatar: null };
  const res = await fetch(`${authUrl()}/api/users/${encodeURIComponent(user.id)}/avatar`, { headers });
  return { displayName, avatar: res.ok ? await res.blob() : null };
}

/** The signed-in user's display name (null when unset) and a blob URL of their picture (null when none). */
export function useProfile(token: string, version = 0): { displayName: string | null; avatar: string | null } {
  const [state, setState] = useState<{ displayName: string | null; avatar: string | null }>({ displayName: null, avatar: null });
  useEffect(() => {
    let revoked = false, made: string | null = null;
    fetchProfile(token).then((p) => {
      if (revoked || !p) return;
      made = p.avatar ? URL.createObjectURL(p.avatar) : null;
      setState({ displayName: p.displayName, avatar: made });
    }).catch(() => { /* fall back to the username and initial */ });
    return () => { revoked = true; if (made) URL.revokeObjectURL(made); setState({ displayName: null, avatar: null }); };
  }, [token, version]);
  return state;
}
