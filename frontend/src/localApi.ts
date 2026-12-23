// Accounts in standalone mode: the backend keeps them, so these are ordinary /api calls. Errors are shown where the
// person is typing, so a wrong password here never goes through the "your session expired" path.
import { Session } from "./api";

async function request<T>(path: string, init: RequestInit = {}, token?: string): Promise<T> {
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (typeof init.body === "string") headers.set("Content-Type", "application/json");
  let res: Response;
  try { res = await fetch(path, { ...init, headers }); }
  catch { throw new Error("Could not reach TTS Studio. Try again in a moment."); }
  if (!res.ok) {
    const detail = await res.json().then((d) => d.detail, () => null);
    throw new Error(typeof detail === "string" ? detail : `Request failed (${res.status}).`);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}
const send = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

export const signIn = (username: string, password: string) => request<Session>("/api/auth/login", send("POST", { username, password }));
export const setUp = (body: { code: string; username: string; password: string }) => request<Session>("/api/auth/setup", send("POST", body));
export const signOut = (token: string) => request<void>("/api/auth/logout", { method: "POST" }, token);

export type Profile = { id: string; username: string; displayName: string | null; avatarUpdatedAt: string | null };
export const getProfile = (token: string) => request<Profile>("/api/account", {}, token);
export const setDisplayName = (token: string, display_name: string) => request<Profile>("/api/account", send("PATCH", { display_name }), token);
export const changePassword = (token: string, current_password: string, new_password: string) =>
  request<void>("/api/account/password", send("POST", { current_password, new_password }), token);
export const uploadAvatar = (token: string, file: File) => {
  const body = new FormData(); body.append("file", file);
  return request<Profile>("/api/account/avatar", { method: "PUT", body }, token);
};
export const removeAvatar = (token: string) => request<Profile>("/api/account/avatar", { method: "DELETE" }, token);
export async function getAvatar(token: string): Promise<Blob | null> {
  const res = await fetch("/api/account/avatar", { headers: { Authorization: `Bearer ${token}` } });
  return res.ok ? res.blob() : null;
}

export const ROLES = ["USER", "TESTER", "MODERATOR", "ADMIN"] as const;
export type Role = (typeof ROLES)[number];
export type ManagedUser = { id: string; username: string; display_name: string | null; role: Role; disabled: boolean; created_at: string };
export const getUsers = (token: string) => request<ManagedUser[]>("/api/admin/users", {}, token);
export const createUser = (token: string, body: { username: string; password: string; role: Role }) =>
  request<ManagedUser>("/api/admin/users", send("POST", body), token);
export const updateUser = (token: string, id: string, body: { role?: Role; disabled?: boolean; password?: string }) =>
  request<ManagedUser>(`/api/admin/users/${encodeURIComponent(id)}`, send("PATCH", body), token);
