// Everything the UI says to the servers. Paths are relative: nginx (or the Vite dev proxy) routes
// /auth to the auth-service and /api to the backend.

export interface Session { token: string; username: string; roles: string[]; expires: string }
export interface Job {
  id: string; kind: "preset" | "clone"; voice: string; voice_label: string; text: string; language: string
  instruct: string | null; state: "queued" | "running" | "done" | "failed" | "cancelled"; error: string | null
  duration_seconds: number | null; created_at: string; owner: string
  progress: { done: number; total: number }; audio_url?: string
}
export interface CloneVoice { id: string; name: string; ref_text: string; created_at: string; audio_url: string }
export interface Voices { presets: { id: string; name: string }[]; clones: CloneVoice[] }
export interface AppConfig {
  kinds: string[]; presets: string[]; languages: string[]; consent_text: string
  max_text_chars: number; max_queued_per_user: number; reference_seconds: { min: number; max: number }
}
export interface QueueStatus {
  queues: Record<string, { available: number; inFlight: number; delayed: number }>; loaded: string | null; gpu?: boolean
}

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(fn: () => void) { onUnauthorized = fn; }

async function message(res: Response): Promise<string> {
  try {
    const data = await res.json();
    const detail = data.detail ?? data.message ?? data.error;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail)) return detail.map((d) => d.msg ?? String(d)).join("; ");
  } catch { /* not JSON */ }
  return `${res.status} ${res.statusText}`.trim();
}

// --- auth-service -----------------------------------------------------------------------------------------

async function authCall(path: "register" | "authenticate", username: string, password: string): Promise<Session> {
  const res = await fetch(`/auth/${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password }),
  });
  if (res.status === 202) {
    throw new ApiError(202, "Admin accounts need a second step (emailed code), which this app does not support yet.");
  }
  if (!res.ok) throw new ApiError(res.status, res.status === 401 ? "Wrong username or password." : await message(res));
  const data = await res.json();
  return { token: data.token, username: data.username ?? username, roles: data.roles ?? [], expires: data.expirationDate };
}
export const login = (u: string, p: string) => authCall("authenticate", u, p);
export const register = (u: string, p: string) => authCall("register", u, p);

// --- backend ----------------------------------------------------------------------------------------------

let token: string | null = null;
export function setToken(t: string | null) { token = t; }

async function call(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (typeof init.body === "string") headers.set("Content-Type", "application/json");
  const res = await fetch(path, { ...init, headers });
  if (res.status === 401) { onUnauthorized(); throw new ApiError(401, "Your session has expired. Sign in again."); }
  if (!res.ok) throw new ApiError(res.status, await message(res));
  return res;
}
const json = async <T,>(path: string, init?: RequestInit): Promise<T> => (await call(path, init)).json();

export const getConfig = () => json<AppConfig>("/api/config");
export const getVoices = () => json<Voices>("/api/voices");
export const getQueue = () => json<QueueStatus>("/api/queue");
export const getJobs = (limit = 50, all = false) => json<Job[]>(`/api/jobs?limit=${limit}${all ? "&all=true" : ""}`);
export const createJob = (body: { kind: string; voice: string; text: string; language: string; instruct?: string }) =>
  json<Job>("/api/jobs", { method: "POST", body: JSON.stringify(body) });
export const cancelJob = (id: string) => json<Job>(`/api/jobs/${id}/cancel`, { method: "POST" });
export const deleteJob = async (id: string) => { await call(`/api/jobs/${id}`, { method: "DELETE" }); };
export const deleteVoice = async (id: string) => { await call(`/api/voices/${id}`, { method: "DELETE" }); };

export function uploadVoice(form: { name: string; transcript: string; consent: boolean; file: File }) {
  const body = new FormData();
  body.set("name", form.name);
  body.set("transcript", form.transcript);
  body.set("consent", String(form.consent));
  body.set("file", form.file);
  return json<CloneVoice>("/api/voices", { method: "POST", body });
}

// --- effects ----------------------------------------------------------------------------------------------

export interface Effects {
  speed: number; pitch: number; bass: number; treble: number; reverb: number; room_size: number
  compress: boolean; telephone: boolean; volume: number
}
export const NEUTRAL_EFFECTS: Effects = {
  speed: 1, pitch: 0, bass: 0, treble: 0, reverb: 0, room_size: 0.5, compress: false, telephone: false, volume: 0,
};
export interface EffectPreset { id: string; name: string; settings: Effects; created_at: string }
export const getEffectPresets = () => json<EffectPreset[]>("/api/effect-presets");
export const saveEffectPreset = (name: string, settings: Effects) =>
  json<EffectPreset>("/api/effect-presets", { method: "POST", body: JSON.stringify({ name, settings }) });
export const deleteEffectPreset = async (id: string) => { await call(`/api/effect-presets/${id}`, { method: "DELETE" }); };
export async function renderAudioUrl(jobId: string, fx: Effects): Promise<string> {
  const res = await call(`/api/jobs/${jobId}/render`, { method: "POST", body: JSON.stringify(fx) });
  return URL.createObjectURL(await res.blob());
}

// <audio src> cannot send an Authorization header, so audio is fetched with the token and played from a blob.
export async function fetchAudioUrl(path: string): Promise<string> {
  const blob = await (await call(path)).blob();
  return URL.createObjectURL(blob);
}
export async function downloadAudio(path: string, filename: string) {
  const url = await fetchAudioUrl(path);
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
