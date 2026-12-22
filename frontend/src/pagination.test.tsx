import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";

const json = (body: unknown, headers: Record<string, string> = {}) =>
  Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json", ...headers } }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); window.history.replaceState(null, "", "/"); localStorage.clear(); });

const job = (i: number) => ({ id: `j${i}`, kind: "preset", voice: "aiden", voice_label: "Anna", text: `Line ${i}`, language: "English", instruct: null, state: "done",
  error: null, duration_seconds: 3, created_at: "", owner: "alice", progress: { done: 1, total: 1 }, audio_url: `/api/jobs/j${i}/audio`, peaks: null, shares: 0 });

test("changing page or filter fetches straight away instead of waiting for the next poll", async () => {
  const jobUrls: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
    const url = String(input);
    if (url === "/api/me") return json({ id: "1", username: "alice", roles: ["USER"], admin: false, email_verified: true });
    if (url === "/api/config") return json({ kinds: ["preset"], presets: ["aiden"], languages: ["English"], consent_text: "", max_text_chars: 500, max_queued_per_user: 2, reference_seconds: { min: 1, max: 30 } });
    if (url === "/api/voices") return json({ presets: [{ id: "aiden", name: "aiden" }], clones: [] });
    if (url === "/api/queue") return json({ queue: { available: 0, inFlight: 0, delayed: 0 }, gpu: true, loaded: null });
    if (url === "/api/effect-presets") return json([]);
    if (url.startsWith("/api/jobs")) {
      jobUrls.push(url);
      const offset = Number(new URL(url, "http://x").searchParams.get("offset"));
      return json([job(offset + 1)], { "X-Total-Count": "30" });   // 30 jobs, so three pages of ten
    }
    return Promise.resolve(new Response("{}", { status: 404 }));
  });
  window.history.replaceState(null, "", "/auth/callback#token=t&username=alice&expires=2999-01-01T00:00:00Z&roles=USER");
  render(<App />);
  const user = userEvent.setup();

  expect((await screen.findAllByText("Line 1")).length).toBeGreaterThan(0);
  expect(screen.getByRole("option", { name: "Page 3 of 3" })).toBeInTheDocument();     // the page count comes from X-Total-Count

  await user.selectOptions(screen.getByRole("combobox", { name: "Page" }), "Page 2 of 3");
  expect((await screen.findAllByText("Line 11")).length).toBeGreaterThan(0);                // well inside the 5 second poll interval
  expect(jobUrls.some((u) => u.includes("offset=10"))).toBe(true);

  await user.selectOptions(screen.getByRole("combobox", { name: "Per page" }), "25");
  await waitFor(() => expect(jobUrls.some((u) => u.includes("limit=25") && u.includes("offset=0"))).toBe(true));
  expect(localStorage.getItem("tts.pageSize")).toBe("25");

  await user.click(screen.getByRole("button", { name: "★ Favorites" }));
  await waitFor(() => expect(jobUrls.some((u) => u.includes("favorite=true") && u.includes("offset=0"))).toBe(true));   // and back on page 1
});
