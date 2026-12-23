import { useEffect, useState } from "react";
import { authUrl, getAuthUser } from "./authApi";

// The profile picture lives in the shared auth service. It needs the bearer token, so it is fetched and
// turned into a blob URL rather than used as a bare <img src>.

type Profile = { displayName: string | null; avatar: Blob | null };

async function fetchProfile(token: string): Promise<Profile> {
  const user = await getAuthUser(token);
  const displayName = user.displayName?.trim() || null;
  if (!user.avatarUpdatedAt) return { displayName, avatar: null };
  const res = await fetch(`${authUrl()}/api/users/${encodeURIComponent(user.id)}/avatar`, { headers: { Authorization: `Bearer ${token}` } });
  return { displayName, avatar: res.ok ? await res.blob() : null };
}

export function useProfile(token: string, version = 0): { displayName: string | null; avatar: string | null } {
  const [state, setState] = useState<{ displayName: string | null; avatar: string | null }>({ displayName: null, avatar: null });
  useEffect(() => {
    let revoked = false, made: string | null = null;
    fetchProfile(token).then((p) => {
      if (revoked) return;
      made = p.avatar ? URL.createObjectURL(p.avatar) : null;
      setState({ displayName: p.displayName, avatar: made });
    }).catch(() => { /* fall back to the username and initial */ });
    return () => { revoked = true; if (made) URL.revokeObjectURL(made); setState({ displayName: null, avatar: null }); };
  }, [token, version]);
  return state;
}
