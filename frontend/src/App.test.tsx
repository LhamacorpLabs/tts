import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";

const config = {
  kinds: ["preset", "clone"], presets: ["aiden"], languages: ["English", "German"], consent_text: "I have permission.",
  max_text_chars: 500, max_queued_per_user: 2, reference_seconds: { min: 1, max: 30 },
};
const voices = { presets: [{ id: "aiden", name: "aiden" }], clones: [{ id: "v1", name: "Me", ref_text: "hi", created_at: "", audio_url: "/api/voices/v1/audio" }] };
let jobs: unknown[] = [];
let verified = true;
let transcript: string | null = "hello there";

function json(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
}

beforeEach(() => {
  URL.createObjectURL = () => "blob:clip"; URL.revokeObjectURL = () => {};   // jsdom cannot make object URLs
  localStorage.clear(); jobs = []; verified = true; transcript = "hello there";
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = String(input), method = init?.method ?? "GET";
    if (url === "/api/me") return json({ id: "1", username: "alice", roles: ["USER"], admin: false, email_verified: verified });
    if (url.endsWith("/api/resend-verification")) return Promise.resolve(new Response(null, { status: 204 }));
    if (url === "/api/config") return json(config);
    if (url === "/api/voices") return json(voices);
    if (url === "/api/voices/transcribe" && method === "POST") return json({ id: "t1", state: "queued", text: null, error: null }, 202);
    if (url === "/api/voices/transcribe/t1") return transcript === null
      ? json({ id: "t1", state: "failed", text: null, error: "The transcription took longer than 60 seconds." })
      : json({ id: "t1", state: "done", text: transcript, error: null });
    if (url === "/api/queue") return json({ queue: { available: 0, inFlight: 0, delayed: 0 }, gpu: true, loaded: null });
    if (url.startsWith("/api/jobs") && method === "POST") {
      const body = JSON.parse(String(init!.body));
      const job = { id: "j1", ...body, voice_label: body.voice, instruct: null, state: "queued", error: null, duration_seconds: null,
        created_at: "", owner: "alice", progress: { done: 0, total: 0 } };
      jobs = [job]; return json(job, 201);
    }
    if (url.startsWith("/api/jobs")) return json(jobs);
    return json({}, 404);
  });
});
afterEach(() => { vi.restoreAllMocks(); window.history.replaceState(null, "", "/"); });

// The shared login page sends the browser back here with the session in the URL fragment.
async function signIn(roles = "USER") {
  window.history.replaceState(null, "", `/auth/callback#token=t&username=alice&expires=2999-01-01T00:00:00Z&roles=${roles}`);
  render(<App />);
  return userEvent.setup();
}

test("sign in, type text and queue a job", async () => {
  const user = await signIn();
  const generate = await screen.findByRole("button", { name: "Generate" });
  expect(generate).toBeDisabled();
  await user.type(screen.getByLabelText("Text"), "Hello world");
  await waitFor(() => expect(generate).toBeEnabled());
  await user.click(generate);
  expect(await screen.findByText("Waiting")).toBeInTheDocument();
});

test("the editor starts minimized, stays open until Escape or the button, and keeps the text", async () => {
  const user = await signIn();
  const box = await screen.findByLabelText("Text");
  expect(box).toHaveAttribute("aria-expanded", "false");
  await user.click(screen.getByRole("button", { name: "Expand" }));
  expect(box).toHaveAttribute("aria-expanded", "true");
  expect(box).toHaveFocus();
  await user.type(box, "Hello world");
  await user.click(screen.getByRole("heading", { name: "Studio" }));   // a click outside leaves it open
  expect(box).toHaveAttribute("aria-expanded", "true");
  await user.keyboard("{Escape}");   // with nothing focused
  expect(box).toHaveAttribute("aria-expanded", "false");
  expect(box).toHaveValue("Hello world");
  await user.click(box);
  await user.click(screen.getByRole("button", { name: "Minimize" }));
  expect(box).toHaveAttribute("aria-expanded", "false");
  await user.click(screen.getByRole("button", { name: "Generate speech" }));
  expect(await screen.findByText("Waiting")).toBeInTheDocument();
});

test("the last choice to open or minimize the editor is remembered, and queueing a job does not change it", async () => {
  const user = await signIn();
  await user.type(await screen.findByLabelText("Text"), "Hello");
  await user.click(screen.getByRole("button", { name: "Generate" }));
  await screen.findByText("Waiting");
  expect(screen.getByLabelText("Text")).toHaveAttribute("aria-expanded", "true");
  expect(localStorage.getItem("tts.editorOpen")).toBe("true");
  cleanup();
  await signIn();
  expect(await screen.findByLabelText("Text")).toHaveAttribute("aria-expanded", "true");
  await user.click(screen.getByRole("button", { name: "Minimize" }));
  expect(localStorage.getItem("tts.editorOpen")).toBe("false");
});

test("Clear empties the text, hides itself and returns focus to the textbox", async () => {
  const user = await signIn();
  const box = await screen.findByLabelText("Text");
  expect(screen.queryByRole("button", { name: "Clear text" })).not.toBeInTheDocument();
  await user.type(box, "Hello world");
  await user.click(screen.getByRole("button", { name: "Clear text" }));
  expect(box).toHaveValue("");
  expect(box).toHaveFocus();
  expect(screen.queryByRole("button", { name: "Clear text" })).not.toBeInTheDocument();
});

test("the page is kept in the URL, so a refresh stays on it", async () => {
  const user = await signIn();
  await user.click(await screen.findByRole("button", { name: "Voices" }));
  expect(window.location.pathname).toBe("/voices");
  cleanup();
  render(<App />);   // a reload on /voices
  expect(await screen.findByRole("button", { name: "Clone a voice" })).toBeInTheDocument();
});

// The clone dialog is one screen: the other fields appear once there is a recording.
async function openClone(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "Voices" }));
  await user.click(await screen.findByRole("button", { name: "Clone a voice" }));
}
const wav = () => new File(["x"], "a.wav", { type: "audio/wav" });

test("creating a voice needs the consent box ticked", async () => {
  transcript = null;                                   // transcription fails: the person types the words
  const user = await signIn();
  await openClone(user);
  expect(screen.getByRole("button", { name: "Create voice" })).toBeDisabled();   // no recording yet
  expect(screen.queryByLabelText(/What is said/)).not.toBeInTheDocument();
  await user.upload(screen.getByLabelText(/Recording/), wav());
  await user.type(screen.getByLabelText(/What is said/), "hello");
  await user.type(screen.getByLabelText("Voice name"), "Mine");
  const create = screen.getByRole("button", { name: "Create voice" });
  expect(create).toBeDisabled();
  await user.click(screen.getByRole("checkbox"));
  expect(create).toBeEnabled();
});

test("choosing a recording does not transcribe it; a button appears to ask for it", async () => {
  const user = await signIn();
  await openClone(user);
  await user.upload(await screen.findByLabelText(/Recording/), wav());
  expect(await screen.findByRole("button", { name: "Transcribe for me" })).toBeInTheDocument();
  const asked = (globalThis.fetch as unknown as { mock: { calls: [unknown, RequestInit?][] } }).mock.calls
    .filter(([url, init]) => String(url) === "/api/voices/transcribe" && init?.method === "POST");
  expect(asked).toHaveLength(0);
  expect(screen.getByLabelText(/What is said/)).toHaveValue("");
  expect(screen.getByLabelText(/What is said/)).toBeEnabled();                                             // type it yourself
});

test("words the person typed are only replaced after they agree", async () => {
  const user = await signIn();
  await openClone(user);
  await user.upload(await screen.findByLabelText(/Recording/), wav());
  const words = screen.getByLabelText(/What is said/);
  await user.type(words, "my own words");
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  await user.click(screen.getByRole("button", { name: "Transcribe for me" }));
  expect(confirm).toHaveBeenCalled();
  expect(words).toHaveValue("my own words");
  confirm.mockReturnValue(true);
  await user.click(screen.getByRole("button", { name: "Transcribe for me" }));
  await waitFor(() => expect(words).toHaveValue("hello there"));
});

test("a transcript is suggested on request and must be confirmed before the voice is created", async () => {
  const user = await signIn();
  await openClone(user);
  await user.upload(await screen.findByLabelText(/Recording/), wav());
  await user.click(await screen.findByRole("button", { name: "Transcribe for me" }));
  const words = screen.getByLabelText(/What is said/);
  await waitFor(() => expect(words).toHaveValue("hello there"));        // filled in, but still editable
  await user.type(screen.getByLabelText("Voice name"), "Mine");
  await user.click(screen.getByLabelText(/I have permission/));
  const create = screen.getByRole("button", { name: "Create voice" });
  expect(create).toBeDisabled();                                         // not confirmed yet
  await user.click(screen.getByLabelText(/I listened/));
  expect(create).toBeEnabled();
  await user.type(words, "!");                                           // editing asks for a new confirmation
  expect(create).toBeDisabled();
  await user.click(screen.getByLabelText(/I listened/));
  expect(create).toBeEnabled();
});

test("when transcription is unavailable the reason is shown and the person types the words", async () => {
  transcript = null;
  const user = await signIn();
  await openClone(user);
  await user.upload(await screen.findByLabelText(/Recording/), wav());
  await user.click(await screen.findByRole("button", { name: "Transcribe for me" }));
  expect(await screen.findByText("The transcription took longer than 60 seconds.")).toBeInTheDocument();
  expect(screen.queryByLabelText(/I listened/)).not.toBeInTheDocument();
  expect(screen.getByLabelText(/What is said/)).toBeEnabled();
});


test("a failed job shows why and can be retried", async () => {
  jobs = [{ id: "f1", kind: "preset", voice: "aiden", voice_label: "aiden", text: "x", language: "English", instruct: null, state: "failed",
    error: "The GPU ran out of memory.", duration_seconds: null, created_at: "", owner: "alice", progress: { done: 0, total: 0 } }];
  const base = (globalThis.fetch as unknown as { getMockImplementation(): typeof fetch }).getMockImplementation();
  const retried: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    if (String(input) === "/api/jobs/f1/retry") { retried.push("f1"); jobs = [{ ...(jobs[0] as object), state: "queued", error: null }]; return json(jobs[0]); }
    return base!(input, init);
  });
  const user = await signIn();
  expect(await screen.findByText("The GPU ran out of memory.")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("Waiting")).toBeInTheDocument();
  expect(retried).toEqual(["f1"]);
});


test("only admins get the GPUs page", async () => {
  await signIn();
  await screen.findByRole("button", { name: "Voices" });
  expect(screen.queryByRole("button", { name: "GPUs" })).not.toBeInTheDocument();
});

test("a moderator also gets the GPUs page", async () => {
  const base = (globalThis.fetch as unknown as { getMockImplementation(): typeof fetch }).getMockImplementation();
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
    String(input) === "/api/admin/workers" ? json([]) : base!(input, init));
  const user = await signIn("MODERATOR");
  await user.click(await screen.findByRole("button", { name: "GPUs" }));
  expect(await screen.findByRole("heading", { name: "GPU workers" })).toBeInTheDocument();
});

const stats = {
  days: 30, generated_at: "2026-12-20T15:00:00+00:00",
  totals: { jobs: 12, done: 10, failed: 2, cancelled: 0, audio_seconds: 600, chars: 1200, users: 2 },
  previous: { jobs: 6, done: 6, failed: 0, cancelled: 0, audio_seconds: 300, chars: 600, users: 1 },
  daily: [{ date: "2026-12-20", jobs: 12, done: 10, failed: 2, cancelled: 0, audio_seconds: 600, chars: 1200 }],
  kinds: { preset: 8, clone: 4 }, languages: [{ name: "English", count: 12 }], voices: [{ name: "aiden", kind: "preset", count: 8 }, { name: "Anna", kind: "clone", count: 4 }],
  heatmap: Array.from({ length: 7 }, () => Array(24).fill(0)),
  gpus: [{ name: "default", jobs: 12, done: 10, failed: 2, audio_seconds: 600, render_seconds: 300 }],
  wait: { median: 3, p95: 20, samples: 12, within_10s: 9, labels: ["<5s", "5–10", "10–30", "30–60", "1–2m", "2–5m", "5m+"], buckets: [8, 1, 3, 0, 0, 0, 0] },
  errors: [{ error: "GPU worker timed out", count: 2, last: "2026-12-19T10:00:00+00:00" }],
  users: [{ name: "alice", jobs: 12, chars: 1200, audio_seconds: 600, cloned_voices: 1, last_active: "2026-12-20T14:00:00+00:00" }],
};

function withStats(users: typeof stats.users | null) {
  const base = (globalThis.fetch as unknown as { getMockImplementation(): typeof fetch }).getMockImplementation();
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
    String(input).startsWith("/api/admin/stats") ? json({ ...stats, users }) : base!(input, init));
}

test("regular users get no Analytics page, not even by its address", async () => {
  window.history.replaceState(null, "", "/analytics");
  await signIn();
  await screen.findByRole("button", { name: "Voices" });
  expect(screen.queryByRole("button", { name: "Analytics" })).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Analytics" })).not.toBeInTheDocument();
});

test("a moderator sees analytics but not the per-user table", async () => {
  withStats(null);
  const user = await signIn("MODERATOR");
  await user.click(await screen.findByRole("button", { name: "Analytics" }));
  expect(await screen.findByRole("heading", { name: "Analytics" })).toBeInTheDocument();
  expect(await screen.findByText("GPU worker timed out")).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Top users" })).not.toBeInTheDocument();
  expect(window.location.pathname).toBe("/analytics");
});

test("an admin sees the per-user table, and it goes away for 'Just me'", async () => {
  withStats(stats.users);
  const user = await signIn("ADMIN");
  await user.click(await screen.findByRole("button", { name: "Analytics" }));
  expect(await screen.findByRole("heading", { name: "Top users" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Just me" }));
  await waitFor(() => expect(screen.queryByRole("heading", { name: "Top users" })).not.toBeInTheDocument());
});

test("the Analytics range and scope are remembered", async () => {
  withStats(stats.users);
  const user = await signIn("ADMIN");
  await user.click(await screen.findByRole("button", { name: "Analytics" }));
  await user.click(screen.getByRole("button", { name: "7 days" }));
  await user.click(screen.getByRole("button", { name: "Just me" }));
  cleanup();
  window.history.replaceState(null, "", "/analytics");
  render(<App />);
  expect(await screen.findByRole("button", { name: "7 days" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "Just me" })).toHaveAttribute("aria-pressed", "true");
});

test("an admin registers a GPU worker and can test, disable and remove it", async () => {
  let workers = [{ id: "w1", name: "default", url: "http://gpu-1:9000", enabled: true, token_set: true, state: "online", loaded: null, job: null }];
  const calls: string[] = [];
  const base = (globalThis.fetch as unknown as { getMockImplementation(): typeof fetch }).getMockImplementation();
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = String(input), method = init?.method ?? "GET";
    if (url === "/api/admin/workers" && method === "GET") return json(workers);
    if (url === "/api/admin/workers" && method === "POST") {
      const body = JSON.parse(String(init!.body));
      calls.push(`add ${body.url} ${body.token}`);
      const added = { id: "w2", name: body.name, url: body.url, enabled: true, token_set: true, state: "online", loaded: null, job: null };
      workers = [...workers, added]; return json(added, 201);
    }
    if (url === "/api/admin/workers/probe") { calls.push(`probe ${JSON.parse(String(init!.body)).url}`); return json({ ok: true, message: "Reachable, and the token is accepted.", warnings: [] }); }
    if (url === "/api/admin/workers/w1" && method === "PATCH") {
      calls.push(`patch ${init!.body}`); workers = [{ ...workers[0], enabled: false, state: "disabled" }, ...workers.slice(1)]; return json(workers[0]);
    }
    if (url === "/api/admin/workers/w2" && method === "DELETE") { calls.push("delete w2"); workers = workers.filter((w) => w.id !== "w2"); return Promise.resolve(new Response(null, { status: 204 })); }
    return base!(input, init);
  });
  vi.spyOn(window, "confirm").mockReturnValue(true);

  const user = await signIn("ADMIN");
  await user.click(await screen.findByRole("button", { name: "GPUs" }));
  expect(await screen.findByText("http://gpu-1:9000")).toBeInTheDocument();

  expect(screen.queryByLabelText("Address")).not.toBeInTheDocument();     // the form stays hidden until asked for
  await user.click(screen.getByRole("button", { name: "Add worker" }));
  const dialog = within(screen.getByRole("dialog"));
  const add = dialog.getByRole("button", { name: "Add worker" });
  expect(add).toBeDisabled();
  await user.type(dialog.getByLabelText("Name"), "gpu-2");
  await user.type(dialog.getByLabelText("Address"), "http://192.168.178.165:9000");
  await user.type(dialog.getByLabelText("Token"), "s3cret");
  await user.click(dialog.getByRole("button", { name: "Test connection" }));
  expect(await screen.findByText("Reachable, and the token is accepted.")).toBeInTheDocument();
  await user.click(add);
  expect(await screen.findByText("http://192.168.178.165:9000")).toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();     // the dialog closes, the token is not kept around

  const [first] = screen.getAllByRole("switch");
  expect(first).toHaveAttribute("aria-checked", "true");
  await user.click(first);
  expect(await screen.findByText("Disabled")).toBeInTheDocument();
  expect(screen.getAllByRole("switch")[0]).toHaveAttribute("aria-checked", "false");
  await user.click(screen.getAllByRole("button", { name: "Remove" })[1]);
  await waitFor(() => expect(screen.queryByText("http://192.168.178.165:9000")).not.toBeInTheDocument());
  expect(calls).toEqual(["probe http://192.168.178.165:9000", "add http://192.168.178.165:9000 s3cret",
    'patch {"enabled":false}', "delete w2"]);
});

test("the sidebar counts GPUs when there are several", async () => {
  const base = (globalThis.fetch as unknown as { getMockImplementation(): typeof fetch }).getMockImplementation();
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
    String(input) === "/api/queue"
      ? json({ queue: { available: 0, inFlight: 0, delayed: 0 }, gpu: true, loaded: null, workers: { online: 2, total: 3 } })
      : base!(input, init));
  await signIn();
  expect(await screen.findByText("2 of 3 GPUs online")).toBeInTheDocument();
});

test("an unverified email sees the verify screen, can resend, and gets in once verified", async () => {
  verified = false;
  const user = await signIn();
  expect(await screen.findByRole("heading", { name: /verify your email/i })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Generate" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Resend verification email" }));
  expect(await screen.findByText(/new link is on its way/i)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /I have verified/ }));
  expect(await screen.findByText(/not verified yet/i)).toBeInTheDocument();
  verified = true;
  await user.click(screen.getByRole("button", { name: /I have verified/ }));
  expect(await screen.findByRole("button", { name: "Generate" })).toBeInTheDocument();
});

test("an unknown address shows the 404 page, with no sign-in needed", async () => {
  window.history.replaceState(null, "", "/no/such/page");
  render(<App />);
  expect(await screen.findByRole("heading", { name: "This page went silent" })).toBeInTheDocument();
  expect(document.querySelector(".nf-path")).toHaveTextContent("/no/such/page");
  expect(screen.getByRole("link", { name: "Back to Studio" })).toHaveAttribute("href", "/");
});

test("known addresses are not 404s", async () => {
  const user = await signIn();
  await user.click(await screen.findByRole("button", { name: "Voices" }));
  expect(screen.queryByText("This page went silent")).not.toBeInTheDocument();
});

const clip = (id: string, text: string, extra = {}) => ({ id, kind: "preset", voice: "aiden", voice_label: "aiden", text, language: "English", instruct: null,
  state: "done", error: null, duration_seconds: 1, created_at: "", owner: "alice", progress: { done: 0, total: 0 }, ...extra });

test("clicking a job puts it in the editor, and Undo brings an unsaved draft back", async () => {
  jobs = [clip("a", "first clip"), clip("b", "second clip", { language: "German" }), clip("c", "broken clip", { state: "failed", error: "GPU went away" })];
  const user = await signIn();
  const box = await screen.findByLabelText("Text");
  await user.type(box, "half written");
  await user.click(await screen.findByRole("button", { name: "first clip" }));
  expect(box).toHaveValue("first clip");
  await user.click(screen.getByRole("button", { name: "second clip" }));   // nothing unsaved here; the first draft is still on offer
  expect(box).toHaveValue("second clip");
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(box).toHaveValue("half written");
  await user.click(screen.getByRole("button", { name: "GPU went away" }));
  expect(box).toHaveValue("broken clip");
});

test("clicking the job already in the editor keeps the changes, and untouched jobs switch without an Undo", async () => {
  jobs = [clip("a", "first clip"), clip("b", "second clip")];
  const user = await signIn();
  const box = await screen.findByLabelText("Text");
  await user.click(await screen.findByRole("button", { name: "first clip" }));
  await user.click(screen.getByRole("button", { name: "second clip" }));
  expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  await user.type(box, " changed");
  await user.click(screen.getByRole("button", { name: "second clip" }));
  expect(box).toHaveValue("second clip changed");
  await user.click(screen.getByRole("button", { name: "first clip" }));
  await user.type(box, "!");   // newer typing: Undo would throw it away, so it is withdrawn
  expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
});

test("the sidebar collapses, keeps its link names, and stays that way", async () => {
  const user = await signIn();
  await user.click(await screen.findByRole("button", { name: "Collapse sidebar" }));
  expect(screen.getByRole("button", { name: "Voices" })).toHaveAttribute("title", "Voices");
  cleanup();
  await signIn();
  await user.click(await screen.findByRole("button", { name: "Expand sidebar" }));
  expect(screen.getByRole("button", { name: "Voices" })).not.toHaveAttribute("title");
});
