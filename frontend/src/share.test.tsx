import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { NEUTRAL_EFFECTS, isNeutral } from "./api";
import { describeEffects } from "./components/ShareDialog";

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
const READY = { requires_pin: false, voice_label: "Anna", language: "English", duration_seconds: 7, peaks: null, allow_download: true,
  text: "The quick brown fox.", audio_url: "/api/public/tok/audio" };

afterEach(() => { cleanup(); vi.restoreAllMocks(); window.history.replaceState(null, "", "/"); localStorage.clear(); });

// --- the listener's page -----------------------------------------------------------------------------------

function openShare(handler: (url: string, init?: RequestInit) => Promise<Response>) {
  window.history.replaceState(null, "", "/s/tok");
  const f = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => handler(String(input), init));
  render(<App />);
  return { f, user: userEvent.setup() };
}

test("a public link shows the player with no sign-in and no login token", async () => {
  const { f } = openShare(() => json(READY));
  expect(await screen.findByText("Anna")).toBeInTheDocument();
  expect(screen.getByText("The quick brown fox.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  const [path, init] = f.mock.calls[0];
  expect(path).toBe("/api/public/tok");
  expect(new Headers((init as RequestInit | undefined)?.headers).get("Authorization")).toBeNull();
});

test("a shared conversation shows the avatars of everyone in it", async () => {
  openShare(() => json({ ...READY, voice_label: "Anna, Ben", speakers: [{ name: "Anna", image_url: "https://img.test/a.png" }, { name: "Ben", image_url: null }] }));
  const stack = await screen.findByRole("img", { name: "Anna, Ben" });
  expect(stack.children).toHaveLength(2);
  expect(stack.querySelector("img")).toHaveAttribute("src", "https://img.test/a.png");
});

test("the download button appears only when the owner allowed it", async () => {
  openShare(() => json(READY));
  const link = await screen.findByRole("link", { name: "Download" });
  expect(link).toHaveAttribute("href", "/api/public/tok/audio?download=true");
  expect(screen.getByRole("button", { name: ".wav" })).toHaveAttribute("aria-pressed", "true");
  await userEvent.click(screen.getByRole("button", { name: ".mp3" }));
  expect(screen.getByRole("button", { name: ".mp3" })).toHaveAttribute("aria-pressed", "true");
  expect(link).toHaveAttribute("href", "/api/public/tok/audio?download=true&format=mp3");
  cleanup();
  openShare(() => json(READY));                                                             // the choice is remembered
  expect(await screen.findByRole("link", { name: "Download" })).toHaveAttribute("href", "/api/public/tok/audio?download=true&format=mp3");
  cleanup();
  openShare(() => json({ ...READY, allow_download: false, text: null }));
  await screen.findByText("Anna");
  expect(screen.queryByRole("link", { name: /Download/ })).toBeNull();
  expect(screen.queryByText("The quick brown fox.")).toBeNull();
});

test("a PIN link asks for the PIN, reports a wrong one, then unlocks", async () => {
  let tries = 0;
  const { user } = openShare((url, init) => {
    if (url === "/api/public/tok") return json({ requires_pin: true, locked_seconds: 0 });
    if (url === "/api/public/tok/unlock") {
      expect(JSON.parse(String(init!.body)).pin).toMatch(/^\d{6}$/);
      return ++tries === 1 ? json({ detail: "Wrong PIN. 4 tries left." }, 403) : json({ ...READY, audio_url: "/api/public/tok/audio?access=1.x" });
    }
    return json({}, 404);
  });
  const field = await screen.findByLabelText("PIN");
  expect(screen.queryByText("Anna")).toBeNull();                           // nothing is shown before the PIN
  const unlock = screen.getByRole("button", { name: "Unlock" });
  expect(unlock).toBeDisabled();
  await user.type(field, "11a1111");                                       // letters are ignored
  expect(field).toHaveValue("111111");
  await user.click(unlock);
  expect(await screen.findByRole("alert")).toHaveTextContent("Wrong PIN. 4 tries left.");
  await user.type(screen.getByLabelText("PIN"), "482913");
  await user.click(screen.getByRole("button", { name: "Unlock" }));
  expect(await screen.findByText("Anna")).toBeInTheDocument();
});

test("too many wrong PINs shows the lockout instead of the form", async () => {
  const { user } = openShare((url) => url === "/api/public/tok"
    ? json({ requires_pin: true, locked_seconds: 0 }) : json({ detail: "Too many attempts. Try again in 15 minutes." }, 429));
  await user.type(await screen.findByLabelText("PIN"), "000000");
  await user.click(screen.getByRole("button", { name: "Unlock" }));
  expect(await screen.findByText("Too many attempts")).toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent("15 minutes");
  expect(screen.queryByLabelText("PIN")).toBeNull();
});

test("an expired or revoked link says so", async () => {
  openShare(() => json({ detail: "This link is no longer available." }, 404));
  expect(await screen.findByText("This link is no longer available")).toBeInTheDocument();
});

// --- the owner's dialog ------------------------------------------------------------------------------------

const done = (extra = {}) => ({ id: "j1", kind: "preset", voice: "aiden", voice_label: "Anna", text: "Hello there.", language: "English", instruct: null,
  state: "done", error: null, duration_seconds: 7, created_at: "", owner: "alice", progress: { done: 0, total: 0 }, audio_url: "/api/jobs/j1/audio",
  peaks: null, shares: 0, ...extra });

function ownerApp(job: unknown, shares: unknown[] = []) {
  const posted: unknown[] = []; const revoked: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = String(input), method = init?.method ?? "GET";
    if (url === "/api/me") return json({ id: "1", username: "alice", roles: ["USER"], admin: false, email_verified: true });
    if (url === "/api/config") return json({ kinds: ["preset"], presets: ["aiden"], languages: ["English"], consent_text: "", max_text_chars: 500, max_queued_per_user: 2, reference_seconds: { min: 1, max: 30 } });
    if (url === "/api/voices") return json({ presets: [{ id: "aiden", name: "aiden" }], clones: [] });
    if (url === "/api/queue") return json({ queue: { available: 0, inFlight: 0, delayed: 0 }, gpu: true, loaded: null });
    if (url === "/api/effect-presets") return json([]);
    if (url === "/api/jobs/j1/shares" && method === "POST") {
      const body = JSON.parse(String(init!.body)); posted.push(body);
      return json({ id: "TOKEN1234567890abcd", job_id: "j1", path: "/s/TOKEN1234567890abcd", has_pin: !!body.pin, pin: body.pin ?? null, with_effects: !!body.effects,
        allow_download: body.allow_download, show_text: body.show_text, expires_at: null, expired: false, created_at: new Date().toISOString(), opened: 0 }, 201);
    }
    if (url === "/api/jobs/j1/shares") return json(shares);
    if (url.startsWith("/api/shares/") && method === "DELETE") { revoked.push(url.split("/").pop()!); return Promise.resolve(new Response(null, { status: 204 })); }
    if (url.startsWith("/api/jobs")) return json([job]);
    return json({}, 404);
  });
  window.history.replaceState(null, "", "/auth/callback#token=t&username=alice&expires=2999-01-01T00:00:00Z&roles=USER");
  render(<App />);
  return { posted, revoked, user: userEvent.setup() };
}

test("creating a PIN link posts the choices and shows the link and PIN once", async () => {
  const { posted, user } = ownerApp(done());
  await user.click(await screen.findByRole("button", { name: "Share Anna" }));
  expect(screen.getByRole("checkbox", { name: /Include current effects/ })).toBeDisabled();   // no effects set: the original is shared
  await user.click(screen.getByRole("button", { name: "PIN protected" }));
  const pin = screen.getByLabelText("PIN") as HTMLInputElement;
  expect(pin.value).toMatch(/^\d{6}$/);
  await user.clear(pin); await user.type(pin, "123");
  expect(screen.getByRole("button", { name: "Create link" })).toBeDisabled();                  // a PIN needs 6 digits
  await user.clear(pin); await user.type(pin, "482913");
  await user.click(screen.getByRole("checkbox", { name: /Allow download/ }));
  await user.click(screen.getByRole("button", { name: "Create link" }));

  expect(posted).toEqual([{ pin: "482913", expires_in_hours: 168, allow_download: true, show_text: false }]);
  expect(await screen.findByText("Link ready")).toBeInTheDocument();
  expect(screen.getByLabelText("Link")).toHaveValue(`${window.location.origin}/s/TOKEN1234567890abcd`);
  expect(screen.getByLabelText("PIN")).toHaveValue("482913");
});

test("a public link with the default choices is play-only, text hidden, no PIN field", async () => {
  const { posted, user } = ownerApp(done());
  await user.click(await screen.findByRole("button", { name: "Share Anna" }));
  expect(screen.queryByLabelText("PIN")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Create link" }));
  await waitFor(() => expect(posted).toHaveLength(1));
  expect(posted[0]).toEqual({ expires_in_hours: 168, allow_download: false, show_text: false });
  expect(screen.queryByLabelText("PIN")).toBeNull();                                          // no PIN row when there is none
});

test("a job that already has links opens on the list, where one can be revoked after confirming", async () => {
  const link = { id: "AAAA1111222233334444", job_id: "j1", path: "/s/AAAA1111222233334444", has_pin: true, pin: "482913", with_effects: true, allow_download: false,
    show_text: false, expires_at: null, expired: false, created_at: new Date().toISOString(), opened: 4 };
  const { revoked, user } = ownerApp(done({ shares: 1 }), [link]);
  await user.click(await screen.findByRole("button", { name: "Share Anna" }));
  expect(await screen.findByText("Opened 4 times")).toBeInTheDocument();
  expect(within(screen.getByRole("dialog")).getByText("With effects")).toBeInTheDocument();
  expect(screen.getByLabelText("Link")).toHaveValue(`${window.location.origin}/s/AAAA1111222233334444`);
  await user.click(screen.getByRole("button", { name: "Revoke" }));
  expect(revoked).toEqual([]);                                                                 // the first click only asks
  await user.click(screen.getByRole("button", { name: "Confirm" }));
  await waitFor(() => expect(revoked).toEqual(["AAAA1111222233334444"]));
});

test("the owner can look up a link's PIN any time, hidden until they ask", async () => {
  const link = { id: "AAAA1111222233334444", job_id: "j1", path: "/s/AAAA1111222233334444", has_pin: true, pin: "482913", with_effects: false, allow_download: false,
    show_text: false, expires_at: null, expired: false, created_at: new Date().toISOString(), opened: 0 };
  const { user } = ownerApp(done({ shares: 2 }), [link, { ...link, id: "OLD", path: "/s/OLD", pin: null }]);
  await user.click(await screen.findByRole("button", { name: "Share Anna" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(await dialog.findAllByLabelText("PIN hidden")).toHaveLength(1);
  expect(dialog.queryByText("482913")).toBeNull();                                             // not on screen until asked
  await user.click(dialog.getByRole("button", { name: "Show PIN" }));
  expect(dialog.getByText("482913")).toBeInTheDocument();
  await user.click(dialog.getByRole("button", { name: "Hide" }));
  expect(dialog.queryByText("482913")).toBeNull();
  expect(dialog.getByText(/PIN is not saved/)).toBeInTheDocument();                           // a link made before PINs were kept
});

test("describeEffects lists only what is set", () => {
  expect(isNeutral(NEUTRAL_EFFECTS)).toBe(true);
  expect(describeEffects(NEUTRAL_EFFECTS)).toBe("");
  expect(describeEffects({ ...NEUTRAL_EFFECTS, speed: 1.5, telephone: true, bass: -3 })).toBe("speed 1.5×, bass -3 dB, telephone");
});
