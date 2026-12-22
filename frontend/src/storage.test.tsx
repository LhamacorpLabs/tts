import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import StorageMeter, { fmtBytes, storageLevel } from "./components/StorageMeter";

const config = {
  kinds: ["preset"], presets: ["aiden"], languages: ["English"], consent_text: "", max_text_chars: 500, max_queued_per_user: 2,
  reference_seconds: { min: 1, max: 30 },
};
let jobs: unknown[] = [];
let storage: { used_bytes: number; quota_bytes: number; breakdown?: unknown } = { used_bytes: 120_000_000, quota_bytes: 500_000_000 };

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
    const url = String(input);
    if (url === "/api/me") return json({ id: "1", username: "alice", roles: ["USER"], admin: false, email_verified: true });
    if (url === "/api/config") return json(config);
    if (url === "/api/storage") return json(storage);
    if (url === "/api/voices") return json({ presets: [{ id: "aiden", name: "aiden" }], clones: [] });
    if (url === "/api/queue") return json({ queue: { available: 0, inFlight: 0, delayed: 0 }, gpu: true, loaded: null });
    if (url.includes("state=active")) return json((jobs as { state: string }[]).filter((j) => j.state === "queued" || j.state === "running"));
    if (url.startsWith("/api/jobs")) return json(jobs);
    return json({}, 404);
  });
});
afterEach(() => { vi.restoreAllMocks(); window.history.replaceState(null, "", "/"); });

async function signIn() {
  window.history.replaceState(null, "", "/auth/callback#token=t&username=alice&expires=2999-01-01T00:00:00Z&roles=USER");
  render(<App />);
  return userEvent.setup();
}

test("sizes are written in decimal MB and GB", () => {
  expect(fmtBytes(0)).toBe("0.0 MB");
  expect(fmtBytes(4_200_000)).toBe("4.2 MB");
  expect(fmtBytes(120_400_000)).toBe("120 MB");
  expect(fmtBytes(1_500_000_000)).toBe("1.5 GB");
});

test("the level turns to warning at 80% and full at 100%; no limit is never a warning", () => {
  expect(storageLevel({ used_bytes: 399, quota_bytes: 500 })).toBe("ok");
  expect(storageLevel({ used_bytes: 400, quota_bytes: 500 })).toBe("warn");
  expect(storageLevel({ used_bytes: 500, quota_bytes: 500 })).toBe("full");
  expect(storageLevel({ used_bytes: 9e12, quota_bytes: 0 })).toBe("ok");
  expect(storageLevel(null)).toBe("ok");
});

test("nothing is shown while unknown or when there is no limit", () => {
  const { container, rerender } = render(<StorageMeter storage={null} />);
  expect(container).toBeEmptyDOMElement();
  rerender(<StorageMeter storage={{ used_bytes: 5, quota_bytes: 0 }} />);
  expect(container).toBeEmptyDOMElement();
});

test("the sidebar shows the usage", async () => {
  await signIn();
  expect(await screen.findByRole("button", { name: "Storage: 120 MB of 500 MB used" })).toBeInTheDocument();
});

test("a full storage disables Generate and says why", async () => {
  storage = { used_bytes: 500_000_000, quota_bytes: 500_000_000 };
  const user = await signIn();
  expect(await screen.findByText(/Storage full/)).toBeInTheDocument();
  await user.type(screen.getByLabelText("Text"), "Hello world");
  expect(screen.getByRole("button", { name: "Generate" })).toBeDisabled();
  expect(screen.getByText(/Your storage is full/)).toBeInTheDocument();
  storage = { used_bytes: 120_000_000, quota_bytes: 500_000_000 };
});

test("the meter stays in the sidebar on other pages", async () => {
  const user = await signIn();
  await user.click(await screen.findByRole("button", { name: "Voices" }));
  expect(await screen.findByRole("button", { name: "Storage: 120 MB of 500 MB used" })).toBeInTheDocument();
});

test("a finished job shows its size next to the duration", async () => {
  jobs = [{ id: "j1", kind: "preset", voice: "aiden", voice_label: "aiden", text: "hi", language: "English", instruct: null, state: "done",
    error: null, duration_seconds: 3, created_at: "", owner: "alice", progress: { done: 1, total: 1 }, size_bytes: 1_200_000, audio_url: "/api/jobs/j1/audio" }];
  await signIn();
  expect(await screen.findByText(/EN · .* · 1\.2 MB/)).toBeInTheDocument();
  jobs = [];
});

test("hovering or focusing the meter opens a card with what the usage is made of", async () => {
  storage = { used_bytes: 6_700_000, quota_bytes: 100_000_000, breakdown: { audio: 3_300_000, voices: 3_400_000, share_copies: 0 } };
  const user = await signIn();
  const pill = await screen.findByRole("button", { name: "Storage: 6.7 MB of 100 MB used" });
  expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  await user.hover(pill);
  const card = await screen.findByRole("tooltip");
  expect(card).toHaveTextContent("93 MB left");
  expect(card).toHaveTextContent(/Audio3\.3 MB3%/);
  expect(card).toHaveTextContent(/Cloned voices3\.4 MB3%/);
  expect(card).toHaveTextContent(/Share copies0\.0 MB0%/);
  await user.unhover(pill);
  expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  pill.focus();                                            // keyboard focus opens it too, and Escape closes it
  expect(await screen.findByRole("tooltip")).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  storage = { used_bytes: 120_000_000, quota_bytes: 500_000_000 };
});

test("the meter is updated as soon as a job finishes, without waiting for the sidebar's turn", async () => {
  const job = { id: "j1", kind: "preset", voice: "aiden", voice_label: "aiden", text: "hi", language: "English", instruct: null, state: "running",
    error: null, duration_seconds: null, created_at: "", owner: "alice", progress: { done: 0, total: 1 } };
  jobs = [job];
  storage = { used_bytes: 1_000_000, quota_bytes: 500_000_000 };
  await signIn();
  expect(await screen.findByRole("button", { name: "Storage: 1.0 MB of 500 MB used" })).toBeInTheDocument();
  storage = { used_bytes: 2_000_000, quota_bytes: 500_000_000 };
  jobs = [{ ...job, state: "done", duration_seconds: 3, audio_url: "/api/jobs/j1/audio" }];
  // The Studio looks at its jobs every 5 s; the sidebar asks for storage only every 15 s.
  expect(await screen.findByRole("button", { name: "Storage: 2.0 MB of 500 MB used" }, { timeout: 8000 })).toBeInTheDocument();
  jobs = [];
  storage = { used_bytes: 120_000_000, quota_bytes: 500_000_000 };
}, 12_000);
