import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";

const config = {
  kinds: ["preset", "clone"], presets: ["aiden"], languages: ["English", "German"], consent_text: "I have permission.",
  max_text_chars: 5000, max_queued_per_user: 2, reference_seconds: { min: 1, max: 30 },
};
const voices = { presets: [{ id: "aiden", name: "aiden" }], clones: [{ id: "v1", name: "Me", ref_text: "hi", created_at: "", audio_url: "/api/voices/v1/audio" }] };
let jobs: unknown[] = [];

function json(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
}

beforeEach(() => {
  localStorage.clear(); jobs = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = String(input), method = init?.method ?? "GET";
    if (url === "/auth/authenticate") return json({ token: "t", username: "alice", roles: ["USER"], expirationDate: "2999-01-01T00:00:00Z" });
    if (url === "/api/config") return json(config);
    if (url === "/api/voices") return json(voices);
    if (url === "/api/queue") return json({ queues: { preset: { available: 0, inFlight: 0, delayed: 0 }, clone: { available: 0, inFlight: 0, delayed: 0 } }, loaded: null });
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
afterEach(() => vi.restoreAllMocks());

async function signIn() {
  const user = userEvent.setup();
  render(<App />);
  await user.type(screen.getByLabelText("Username"), "alice");
  await user.type(screen.getByLabelText("Password"), "pw");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  return user;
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

test("cloned voices appear in the voice picker", async () => {
  await signIn();
  expect(await screen.findByRole("option", { name: "Me" })).toBeInTheDocument();
});

test("creating a voice needs the consent box ticked", async () => {
  const user = await signIn();
  await user.click(await screen.findByRole("button", { name: "Voices" }));
  await user.type(await screen.findByLabelText("Name"), "Mine");
  await user.upload(screen.getByLabelText(/Recording/), new File(["x"], "a.wav", { type: "audio/wav" }));
  await user.type(screen.getByLabelText(/Exact words/), "hello");
  const create = screen.getByRole("button", { name: "Create voice" });
  expect(create).toBeDisabled();
  await user.click(screen.getByRole("checkbox"));
  expect(create).toBeEnabled();
});

test("the generate button is blocked at the per-user queue limit", async () => {
  jobs = [1, 2].map((n) => ({ id: `j${n}`, kind: "preset", voice: "aiden", voice_label: "aiden", text: "x", language: "English", instruct: null,
    state: "queued", error: null, duration_seconds: null, created_at: "", owner: "alice", progress: { done: 0, total: 0 } }));
  const user = await signIn();
  await user.type(await screen.findByLabelText("Text"), "More");
  expect(await screen.findByText(/jobs waiting/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Generate" })).toBeDisabled();
});

test("effects panel renders the processed audio and saves a preset", async () => {
  jobs = [{ id: "j9", kind: "preset", voice: "aiden", voice_label: "aiden", text: "x", language: "English", instruct: null,
    state: "done", error: null, duration_seconds: 2, created_at: "", owner: "alice", progress: { done: 1, total: 1 }, audio_url: "/api/jobs/j9/audio" }];
  URL.createObjectURL = vi.fn(() => "blob:fx");
  const saved: unknown[] = [];
  const base = (globalThis.fetch as unknown as { getMockImplementation(): typeof fetch }).getMockImplementation();
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = String(input);
    if (url === "/api/jobs/j9/audio") return Promise.resolve(new Response("RIFF"));
    if (url === "/api/jobs/j9/render") { saved.push(["render", JSON.parse(String(init!.body))]); return Promise.resolve(new Response("RIFF")); }
    if (url === "/api/effect-presets" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)); saved.push(["preset", body]);
      return json({ id: "p1", name: body.name, settings: body.settings, created_at: "" }, 201);
    }
    if (url === "/api/effect-presets") return json([]);
    return base!(input, init);
  });
  const user = await signIn();
  await user.click(await screen.findByRole("button", { name: "Effects…" }));
  const pitch = screen.getByLabelText(/^Pitch/) as HTMLInputElement;
  fireEvent.change(pitch, { target: { value: "3" } });
  await user.click(screen.getByLabelText("Telephone"));
  await user.click(screen.getByRole("button", { name: "Apply & preview" }));
  expect(await screen.findByLabelText("Processed audio")).toBeInTheDocument();
  expect(saved[0]).toEqual(["render", expect.objectContaining({ pitch: 3, telephone: true, speed: 1 })]);
  await user.type(screen.getByLabelText("Preset name"), "Radio");
  await user.click(screen.getByRole("button", { name: "Save preset" }));
  expect(await screen.findByRole("option", { name: "Radio" })).toBeInTheDocument();
});
