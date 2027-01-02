// Paths are relative: nginx (or the Vite dev proxy) routes /api to the backend.

export interface Session { token: string; username: string; roles: string[]; expires: string }
// `span` is a line's position in the finished clip, as fractions of its length.
export interface ScriptLine { kind: "preset" | "clone"; voice: string; label: string; text: string; instruct: string | null; span?: [number, number] }
export interface MusicParams { duration: number; instrumental: boolean; seed: number; model: "turbo" | "sft"; use_lm: boolean; shift: number }
export interface MusicLimits { min_seconds: number; max_seconds: number; max_lyrics_chars: number; max_style_chars: number }
export interface Job {
  lines?: ScriptLine[]; gap_seconds?: number
  params?: MusicParams          // music jobs only; there `instruct` is the style and `text` the lyrics
  id: string; kind: "preset" | "clone" | "conversation" | "music"; voice: string; voice_label: string; text: string; language: string
  instruct: string | null; state: "queued" | "running" | "done" | "failed" | "cancelled"; error: string | null
  duration_seconds: number | null; created_at: string; owner: string
  favorite?: boolean; deleted_at?: string | null; size_bytes?: number | null; progress: { done: number; total: number }; audio_url?: string; peaks?: number[] | null; shares?: number
}
export type Visibility = "private" | "link" | "public"
export interface CloneVoice {
  image_url?: string | null;
  id: string; name: string; ref_text: string; created_at: string; audio_url: string; size_bytes?: number | null; peaks: number[] | null
  visibility?: Visibility; description?: string | null; language?: string | null; shared_at?: string | null; uses?: number; anonymous?: boolean
}
// A voice someone shared, as other people see it: never the reference recording or its words.
export interface LibraryVoice {
  image_url?: string | null;
  id: string; name: string; description: string; language: string | null; owner: string; visibility: Visibility
  shared_at: string | null; uses: number; added: boolean; mine: boolean
}
export interface Voices { presets: { id: string; name: string }[]; clones: CloneVoice[]; library?: LibraryVoice[]; favorites?: string[] }
export interface AppConfig {
  kinds: string[]; presets: string[]; languages: string[]; consent_text: string
  max_text_chars: number; max_queued_per_user: number; max_conversation_chars: number; max_conversation_lines: number; reference_seconds: { min: number; max: number }
  trash_retention_days?: number   // 0: kept until emptied
  music?: MusicLimits | null      // null: this account may not make music
}
export interface Storage { used_bytes: number; quota_bytes: number; breakdown?: { audio: number; voices: number; share_copies: number; trash?: number } }   // quota_bytes 0: no limit
export interface QueueStatus {
  queue: { available: number; inFlight: number; delayed: number }; loaded: string | null; gpu?: boolean
  workers?: { online: number; total: number }
}

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

// The backend is down (redeploying, restarting): nginx answers 502/503/504, or the request never gets an answer at all.
export const UNAVAILABLE_MESSAGE = "TTS Studio is restarting. This usually takes less than a minute.";
export const isUnavailable = (e: unknown) => e instanceof ApiError && e.status === 503;

let down = false;
const downListeners = new Set<(down: boolean) => void>();
function markDown(value: boolean) { if (value !== down) { down = value; downListeners.forEach((fn) => fn(value)); } }
export const isBackendDown = () => down;
export function onBackendDown(fn: (down: boolean) => void) { downListeners.add(fn); return () => { downListeners.delete(fn); }; }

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

// --- backend ----------------------------------------------------------------------------------------------

let token: string | null = null;
export function setToken(t: string | null) { token = t; }

async function call(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (typeof init.body === "string") headers.set("Content-Type", "application/json");
  let res: Response;
  try { res = await fetch(path, { ...init, headers }); }
  catch { markDown(true); throw new ApiError(503, UNAVAILABLE_MESSAGE); }   // network error: nothing answered
  if (res.status === 502 || res.status === 503 || res.status === 504) { markDown(true); throw new ApiError(503, UNAVAILABLE_MESSAGE); }
  markDown(false);
  if (res.status === 401) { onUnauthorized(); throw new ApiError(401, "Your session has expired. Sign in again."); }
  if (!res.ok) throw new ApiError(res.status, await message(res));
  return res;
}
const json = async <T,>(path: string, init?: RequestInit): Promise<T> => (await call(path, init)).json();

export interface Me { id: string; username: string; roles: string[]; admin: boolean; email_verified: boolean }
// Open to users who have not verified their email yet; every other call answers 403 until they have.
export const getMe = () => json<Me>("/api/me");
export const getConfig = () => json<AppConfig>("/api/config");
export const getStorage = () => json<Storage>("/api/storage");
// The server lists your clones newest first; every screen that shows them wants them by name.
export const getVoices = () => json<Voices>("/api/voices").then((v) => ({
  ...v, clones: [...v.clones].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true })),
}));
// `voice` is "preset:<name>" or "clone:<id>".
export const setVoiceFavorite = async (voice: string, favorite: boolean) => {
  const [kind, id] = splitVoice(voice);
  await call(`/api/favorite-voices/${kind}/${encodeURIComponent(id)}`, { method: favorite ? "PUT" : "DELETE" });
};
export const splitVoice = (value: string) => value.split(/:(.*)/s) as [kind: string, id: string];
export const isShared = (v: CloneVoice) => !!v.visibility && v.visibility !== "private";
export const getQueue = () => json<QueueStatus>("/api/queue");
export interface JobQuery { limit?: number; offset?: number; all?: boolean; favorite?: boolean; state?: "all" | "active" | "done" | "trash"; q?: string; kind?: "music" }
const jobsPath = ({ limit = 50, offset = 0, all = false, favorite = false, state = "all", q = "", kind }: JobQuery = {}) =>
  `/api/jobs?limit=${limit}&offset=${offset}${all ? "&all=true" : ""}${favorite ? "&favorite=true" : ""}${state !== "all" ? `&state=${state}` : ""}${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ""}${kind ? `&kind=${kind}` : ""}`;
export const getJobs = (query: JobQuery = {}) => json<Job[]>(jobsPath(query));
// One page of jobs and how many match in all; the count comes in a header, so a server that omits it reads as "just these".
export const getJobsPage = async (query: JobQuery): Promise<{ rows: Job[]; total: number }> => {
  const res = await call(jobsPath(query));
  const rows: Job[] = await res.json();
  return { rows, total: Number(res.headers.get("X-Total-Count")) || (query.offset ?? 0) + rows.length };
};
export const setFavorite = (id: string, favorite: boolean) => json<Job>(`/api/jobs/${id}/favorite`, { method: favorite ? "PUT" : "DELETE" });
export const createJob = (body: { kind: string; voice: string; text: string; language: string; instruct?: string }) =>
  json<Job>("/api/jobs", { method: "POST", body: JSON.stringify(body) });
export interface NewConversation { kind: "conversation"; language: string; gap_seconds: number; lines: { kind: string; voice: string; text: string; instruct?: string }[] }
export const createMusic = (body: Omit<MusicParams, "seed"> & { style: string; lyrics: string; seed?: number }) =>
  json<Job>("/api/music", { method: "POST", body: JSON.stringify(body) });
export const createConversation = (body: NewConversation) => json<Job>("/api/jobs", { method: "POST", body: JSON.stringify(body) });
export const retryJob = (id: string) => json<Job>(`/api/jobs/${id}/retry`, { method: "POST" });
export const cancelJob = (id: string) => json<Job>(`/api/jobs/${id}/cancel`, { method: "POST" });
export const deleteJob = async (id: string) => { await call(`/api/jobs/${id}`, { method: "DELETE" }); };   // to the Trash
export const restoreJob = (id: string) => json<Job>(`/api/jobs/${id}/restore`, { method: "POST" });
export const purgeJob = async (id: string) => { await call(`/api/trash/${id}`, { method: "DELETE" }); };
export const emptyTrash = async () => { await call("/api/trash", { method: "DELETE" }); };
export const renameVoice = (id: string, name: string) =>
  json<CloneVoice>(`/api/voices/${id}`, { method: "PATCH", body: JSON.stringify({ name }) });
export const uploadVoiceImage = (id: string, file: File) => {
  const body = new FormData(); body.set("file", file);
  return json<CloneVoice>(`/api/voices/${id}/image`, { method: "PUT", body });
};
export const removeVoiceImage = (id: string) => json<CloneVoice>(`/api/voices/${id}/image`, { method: "DELETE" });
export const deleteVoice = async (id: string) => { await call(`/api/voices/${id}`, { method: "DELETE" }); };

export const getLibrary = (q = "") => json<LibraryVoice[]>(`/api/library${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ""}`);
export const getLibraryVoice = (id: string) => json<LibraryVoice>(`/api/library/${encodeURIComponent(id)}`);
export const addLibraryVoice = async (id: string) => { await call(`/api/library/${id}/add`, { method: "POST" }); };
export const removeLibraryVoice = async (id: string) => { await call(`/api/library/${id}/add`, { method: "DELETE" }); };
export const shareVoice = (id: string, body: { description: string; language: string; visibility: "public" | "link"; consent: boolean; anonymous: boolean }) =>
  json<CloneVoice>(`/api/voices/${id}/share`, { method: "PUT", body: JSON.stringify(body) });
export const unshareVoice = (id: string) => json<CloneVoice>(`/api/voices/${id}/share`, { method: "DELETE" });
export const libraryLink = (id: string) => `${window.location.origin}/library?voice=${encodeURIComponent(id)}`;

export function uploadVoice(form: { name: string; transcript: string; consent: boolean; file: File }) {
  const body = new FormData();
  body.set("name", form.name);
  body.set("transcript", form.transcript);
  body.set("consent", String(form.consent));
  body.set("file", form.file);
  return json<CloneVoice>("/api/voices", { method: "POST", body });
}

export interface Transcription { id: string; state: "queued" | "running" | "done" | "failed"; text: string | null; error: string | null }
export function transcribeVoice(file: File) {
  const body = new FormData();
  body.set("file", file);
  return json<Transcription>("/api/voices/transcribe", { method: "POST", body });
}
export const getTranscription = (id: string) => json<Transcription>(`/api/voices/transcribe/${id}`);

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

export const saveEffectsClip = (jobId: string, fx: Effects) => json<Job>(`/api/jobs/${jobId}/effects-clip`, { method: "POST", body: JSON.stringify(fx) });

// <audio src> cannot send an Authorization header, so audio is fetched with the token and played from a blob.
export async function fetchAudioUrl(path: string): Promise<string> {
  const blob = await (await call(path)).blob();
  return URL.createObjectURL(blob);
}
export async function downloadAudio(path: string, filename: string) {
  saveFile(await fetchAudioUrl(path), filename);
}
export function saveFile(url: string, filename: string) {
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export const exportVoice = (id: string, name: string) => downloadAudio(`/api/voices/${id}/export`, `${name}.zip`);
export const exportAllVoices = () => downloadAudio("/api/voices/export", "voices.zip");

// --- GPU workers (admin) ----------------------------------------------------------------------------------

export interface GpuWorker {
  id: string; name: string; url: string; enabled: boolean; token_set: boolean
  music_url?: string; music_online?: boolean | null   // the music worker on the same card
  state: "online" | "offline" | "disabled" | "starting"; loaded: string | null
  job: { id: string; voice: string; started_at: string } | null
}
export interface ProbeResult { ok: boolean; message: string; loaded?: string | null; warnings?: string[] }
export const getWorkers = () => json<GpuWorker[]>("/api/admin/workers");
export const addWorker = (body: { name: string; url: string; token: string; music_url?: string }) =>
  json<GpuWorker>("/api/admin/workers", { method: "POST", body: JSON.stringify(body) });
export const updateWorker = (id: string, body: { name?: string; url?: string; token?: string; enabled?: boolean; music_url?: string }) =>
  json<GpuWorker>(`/api/admin/workers/${id}`, { method: "PATCH", body: JSON.stringify(body) });
export const removeWorker = async (id: string) => { await call(`/api/admin/workers/${id}`, { method: "DELETE" }); };
export const probeWorker = (body: { url: string; token?: string; id?: string; music?: boolean }) =>
  json<ProbeResult>("/api/admin/workers/probe", { method: "POST", body: JSON.stringify(body) });

// --- share links ------------------------------------------------------------------------------------------

export interface Share {
  id: string; job_id: string; path: string; has_pin: boolean; pin: string | null; with_effects: boolean; allow_download: boolean
  show_text: boolean; expires_at: string | null; expired: boolean; created_at: string; opened: number
}
export interface ShareOptions {
  pin?: string; expires_in_hours: number | null; allow_download: boolean; show_text: boolean; effects?: Effects
}
export const createShare = (jobId: string, body: ShareOptions) =>
  json<Share>(`/api/jobs/${jobId}/shares`, { method: "POST", body: JSON.stringify(body) });
export const getShares = (jobId: string) => json<Share[]>(`/api/jobs/${jobId}/shares`);
export const revokeShare = async (token: string) => { await call(`/api/shares/${token}`, { method: "DELETE" }); };
export const shareUrl = (share: Pick<Share, "path">) => `${window.location.origin}${share.path}`;

export const sameEffects = (a: Effects, b: Effects) => (Object.keys(NEUTRAL_EFFECTS) as (keyof Effects)[]).every((k) => a[k] === b[k]);
export const isNeutral = (fx: Effects) => sameEffects(fx, NEUTRAL_EFFECTS);

// Made without the login token: the link is the credential.
export interface PublicShare {
  requires_pin: boolean; locked_seconds?: number
  voice_label?: string; image_url?: string | null; speakers?: { name: string; image_url: string | null }[] | null; language?: string; duration_seconds?: number; peaks?: number[] | null
  allow_download?: boolean; text?: string | null; audio_url?: string
}
async function open(path: string, init?: RequestInit): Promise<PublicShare> {
  const res = await fetch(path, init);
  if (!res.ok) throw new ApiError(res.status, await message(res));
  return res.json();
}
export const getPublicShare = (token: string) => open(`/api/public/${encodeURIComponent(token)}`);
export const unlockShare = (token: string, pin: string) =>
  open(`/api/public/${encodeURIComponent(token)}/unlock`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pin }) });

// Analytics (admins and moderators). `users` is null unless an admin asks for everyone's numbers.
export interface StatTotals { jobs: number; done: number; failed: number; cancelled: number; audio_seconds: number; chars: number; users: number }
export interface Stats {
  days: number; generated_at: string; totals: StatTotals; previous: StatTotals
  daily: ({ date: string } & Omit<StatTotals, "users">)[]
  kinds: { preset: number; clone: number; conversation?: number; music?: number }
  languages: { name: string; count: number }[]
  voices: { name: string; kind: "preset" | "clone"; count: number }[]
  heatmap: number[][]
  gpus: { name: string; jobs: number; done: number; failed: number; audio_seconds: number; render_seconds: number }[]
  wait: { median: number; p95: number; samples: number; within_10s: number; labels: string[]; buckets: number[] }
  errors: { error: string; count: number; last: string }[]
  users: { name: string; jobs: number; chars: number; audio_seconds: number; cloned_voices: number; last_active: string }[] | null
}
export const getStats = (days: number, scope: "all" | "me") => json<Stats>(`/api/admin/stats?days=${days}&scope=${scope}`);
