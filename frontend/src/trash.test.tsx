import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";

const json = (body: unknown, status = 200) => Promise.resolve(new Response(status === 204 ? null : JSON.stringify(body), { status }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); window.history.replaceState(null, "", "/"); localStorage.clear(); });

const job = { id: "j1", kind: "preset", voice: "aiden", voice_label: "Anna", text: "Old line", language: "English", instruct: null, state: "done", error: null,
  duration_seconds: 3, created_at: "", owner: "alice", progress: { done: 1, total: 1 }, audio_url: "/api/jobs/j1/audio", peaks: null, shares: 0,
  deleted_at: new Date().toISOString() };

test("the Trash tab restores, and asks before removing for good", async () => {
  const calls: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = String(input), method = init?.method ?? "GET";
    if (method !== "GET") { calls.push(`${method} ${url}`); return url.endsWith("/restore") ? json(job) : json(null, 204); }
    if (url === "/api/me") return json({ id: "1", username: "alice", roles: ["USER"], admin: false, email_verified: true });
    if (url === "/api/config") return json({ kinds: ["preset"], presets: ["aiden"], languages: ["English"], consent_text: "", max_text_chars: 500, max_queued_per_user: 2,
      reference_seconds: { min: 1, max: 30 }, trash_retention_days: 7 });
    if (url === "/api/voices") return json({ presets: [{ id: "aiden", name: "aiden" }], clones: [] });
    if (url === "/api/queue") return json({ queue: { available: 0, inFlight: 0, delayed: 0 }, gpu: true, loaded: null });
    if (url === "/api/effect-presets") return json([]);
    if (url.startsWith("/api/jobs")) return json(url.includes("state=trash") ? [job] : []);
    return json({}, 404);
  });
  window.history.replaceState(null, "", "/auth/callback#token=t&username=alice&expires=2999-01-01T00:00:00Z&roles=USER");
  render(<App />);
  const user = userEvent.setup();

  await user.click(await screen.findByRole("button", { name: "Trash" }));
  expect(await screen.findByText(/7 days left/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Restore Anna" }));
  await waitFor(() => expect(calls).toContain("POST /api/jobs/j1/restore"));

  await user.click(screen.getByRole("button", { name: "Empty Trash" }));
  expect(calls).not.toContain("DELETE /api/trash");
  await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Empty Trash" }));
  await waitFor(() => expect(calls).toContain("DELETE /api/trash"));
});
