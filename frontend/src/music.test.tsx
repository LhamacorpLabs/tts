import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";

const config = {
  kinds: ["preset", "clone"], presets: ["aiden"], languages: ["English"], consent_text: "I have permission.",
  max_text_chars: 500, max_queued_per_user: 2, reference_seconds: { min: 1, max: 30 },
};
const limits = { min_seconds: 10, max_seconds: 120, max_lyrics_chars: 2000, max_style_chars: 512 };
let music: typeof limits | null = limits;
let posted: Record<string, unknown>[] = [];
let songs: unknown[] = [];

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));

beforeEach(() => {
  localStorage.clear(); music = limits; posted = []; songs = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = String(input), method = init?.method ?? "GET";
    if (url === "/api/me") return json({ id: "1", username: "demo", roles: ["TESTER"], admin: false, email_verified: true });
    if (url === "/api/config") return json({ ...config, music });
    if (url === "/api/voices") return json({ presets: [{ id: "aiden", name: "aiden" }], clones: [] });
    if (url === "/api/queue") return json({ queue: { available: 0, inFlight: 0, delayed: 0 }, gpu: true, loaded: null });
    if (url === "/api/music" && method === "POST") {
      const body = JSON.parse(String(init!.body));
      posted.push(body);
      const job = { id: "m1", kind: "music", voice: "", voice_label: body.style, text: body.lyrics, instruct: body.style,
        language: "English", state: "queued", error: null, duration_seconds: null, created_at: "", owner: "demo",
        progress: { done: 0, total: 0 }, params: { seed: 42, ...body } };
      songs = [job]; return json(job, 201);
    }
    if (url.startsWith("/api/jobs")) return json(songs);
    return json({}, 404);
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); window.history.replaceState(null, "", "/"); });

async function signIn() {
  window.history.replaceState(null, "", "/auth/callback#token=t&username=demo&expires=2999-01-01T00:00:00Z&roles=TESTER");
  render(<App />);
  return userEvent.setup();
}

test("without access the Studio has no Music tab", async () => {
  music = null;
  localStorage.setItem("tts.draft", JSON.stringify({ mode: "music" }));   // remembered from when it was allowed
  await signIn();
  await screen.findByLabelText("Text");
  expect(screen.queryByRole("button", { name: "Music" })).toBeNull();
});

test("a tester makes a song in the Studio with the chosen settings and can load them again", async () => {
  const user = await signIn();
  await user.click(await screen.findByRole("button", { name: "Music" }));
  const generate = await screen.findByRole("button", { name: "Generate" });
  expect(generate).toBeDisabled();
  await user.type(screen.getByLabelText("Style"), "industrial metal");
  expect(generate).toBeDisabled();                                   // lyrics are needed unless it is instrumental
  await user.click(screen.getByRole("switch", { name: "Instrumental" }));
  await user.click(screen.getByText("Model settings"));
  await user.selectOptions(screen.getByLabelText("Precision"), "full");
  await user.selectOptions(screen.getByLabelText("Steps"), "40");
  await user.click(generate);
  expect(await screen.findByText("Waiting")).toBeInTheDocument();
  expect(posted).toEqual([{ style: "industrial metal", lyrics: "", duration: 60, instrumental: true, model: "full", steps: 40, guidance: 1.7 }]);
  await user.clear(screen.getByLabelText("Style"));
  await user.click(screen.getByRole("button", { name: "Single voice" }));
  await user.click(screen.getByRole("button", { name: "industrial metal" }));   // the song's row opens the Music tab
  expect(screen.getByLabelText("Style")).toHaveValue("industrial metal");
  await waitFor(() => expect(screen.getByLabelText("Seed")).toHaveValue("42"));
});
