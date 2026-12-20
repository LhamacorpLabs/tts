import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";

const config = {
  kinds: ["preset", "clone"], presets: ["aiden"], languages: ["English", "German"], consent_text: "I have permission.",
  max_text_chars: 5000, max_queued_per_user: 2, reference_seconds: { min: 1, max: 30 },
};
const voices = { presets: [{ id: "aiden", name: "aiden" }], clones: [{ id: "v1", name: "Me", ref_text: "hi", created_at: "", audio_url: "/api/voices/v1/audio" }] };
let jobs: unknown[] = [];
let verified = true;

function json(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
}

beforeEach(() => {
  localStorage.clear(); jobs = []; verified = true;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = String(input), method = init?.method ?? "GET";
    if (url === "/api/me") return json({ id: "1", username: "alice", roles: ["USER"], admin: false, email_verified: verified });
    if (url.endsWith("/api/resend-verification")) return Promise.resolve(new Response(null, { status: 204 }));
    if (url === "/api/config") return json(config);
    if (url === "/api/voices") return json(voices);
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
async function signIn() {
  window.history.replaceState(null, "", "/auth/callback#token=t&username=alice&expires=2999-01-01T00:00:00Z&roles=USER");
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

test("creating a voice needs the consent box ticked", async () => {
  const user = await signIn();
  await user.click(await screen.findByRole("button", { name: "Voices" }));
  await user.type(await screen.findByLabelText(/Name$/), "Mine");
  await user.upload(screen.getByLabelText(/Recording/), new File(["x"], "a.wav", { type: "audio/wav" }));
  await user.type(screen.getByLabelText(/Exact words/), "hello");
  const create = screen.getByRole("button", { name: "Create voice" });
  expect(create).toBeDisabled();
  await user.click(screen.getByRole("checkbox"));
  expect(create).toBeEnabled();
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
