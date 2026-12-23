import { useEffect, useState } from "react";
import { authUrl, getAuthUser } from "./authApi";
import { getAvatar, getProfile } from "./localApi";
import type { Mode } from "./mode";

// The profile picture lives in the shared auth service (in standalone mode, in the backend). It needs the bearer token, so it is fetched and
// turned into a blob URL rather than used as a bare <img src>.

type Profile = { displayName: string | null; avatar: Blob | null };

async function fetchProfile(token: string, mode: Mode): Promise<Profile> {
  if (mode === "standalone") {
    const me = await getProfile(token);
    return { displayName: me.displayName, avatar: me.avatarUpdatedAt ? await getAvatar(token) : null };
  }
  const user = await getAuthUser(token);
  const displayName = user.displayName?.trim() || null;
  if (!user.avatarUpdatedAt) return { displayName, avatar: null };
  const res = await fetch(`${authUrl()}/api/users/${encodeURIComponent(user.id)}/avatar`, { headers: { Authorization: `Bearer ${token}` } });
  return { displayName, avatar: res.ok ? await res.blob() : null };
}

export function useProfile(token: string, version = 0, mode: Mode = "external"): { displayName: string | null; avatar: string | null } {
  const [state, setState] = useState<{ displayName: string | null; avatar: string | null }>({ displayName: null, avatar: null });
  useEffect(() => {
    let revoked = false, made: string | null = null;
    fetchProfile(token, mode).then((p) => {
      if (revoked) return;
      made = p.avatar ? URL.createObjectURL(p.avatar) : null;
      setState({ displayName: p.displayName, avatar: made });
    }).catch(() => { /* fall back to the username and initial */ });
    return () => { revoked = true; if (made) URL.revokeObjectURL(made); setState({ displayName: null, avatar: null }); };
  }, [token, version, mode]);
  return state;
}
