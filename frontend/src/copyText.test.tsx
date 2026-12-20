import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { copyText } from "./copyText";

const json = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, "", "/"); localStorage.clear(); });

function setClipboard(writeText: ((t: string) => Promise<void>) | undefined, secure = true) {
  Object.defineProperty(navigator, "clipboard", { value: writeText ? { writeText } : undefined, configurable: true });
  Object.defineProperty(window, "isSecureContext", { value: secure, configurable: true });
}

test("copyText uses the clipboard API when the page is secure", async () => {
  const write = vi.fn().mockResolvedValue(undefined);
  setClipboard(write);
  expect(await copyText("hello")).toBe(true);
  expect(write).toHaveBeenCalledWith("hello");
});

test("on a plain-http page it falls back to selecting a hidden field and copying", async () => {
  setClipboard(undefined, false);
  let copied = "";
  document.execCommand = vi.fn(() => { copied = (document.querySelector("textarea") as HTMLTextAreaElement).value; return true; });
  expect(await copyText("from http")).toBe(true);
  expect(copied).toBe("from http");
  expect(document.querySelector("textarea")).toBeNull();                        // the helper field is removed again
});

test("copyText reports failure instead of pretending", async () => {
  setClipboard(vi.fn().mockRejectedValue(new Error("denied")));
  document.execCommand = vi.fn(() => false);
  expect(await copyText("x")).toBe(false);
});

test("each generation has a button that copies its full text and shows it was copied", async () => {
  const text = "A long passage that the list only shows the start of, to be copied in full.";
  const jobs = [
    { id: "j1", kind: "preset", voice: "aiden", voice_label: "Anna", text, language: "English", instruct: null, state: "done", error: null, duration_seconds: 7,
      created_at: "", owner: "alice", progress: { done: 0, total: 0 }, audio_url: "/api/jobs/j1/audio", peaks: null, shares: 0 },
    { id: "j2", kind: "preset", voice: "aiden", voice_label: "Bob", text: "Never finished.", language: "English", instruct: null, state: "failed", error: "GPU out of memory",
      duration_seconds: null, created_at: "", owner: "alice", progress: { done: 0, total: 0 } },
  ];
  vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
    const url = String(input);
    if (url === "/api/me") return json({ id: "1", username: "alice", roles: ["USER"], admin: false, email_verified: true });
    if (url === "/api/config") return json({ kinds: ["preset"], presets: ["aiden"], languages: ["English"], consent_text: "", max_text_chars: 5000, max_queued_per_user: 2, reference_seconds: { min: 1, max: 30 } });
    if (url === "/api/voices") return json({ presets: [{ id: "aiden", name: "aiden" }], clones: [] });
    if (url === "/api/queue") return json({ queue: { available: 0, inFlight: 0, delayed: 0 }, gpu: true, loaded: null });
    if (url === "/api/effect-presets") return json([]);
    if (url.startsWith("/api/jobs")) return json(jobs);
    return Promise.resolve(new Response("{}", { status: 404 }));
  });
  window.history.replaceState(null, "", "/auth/callback#token=t&username=alice&expires=2999-01-01T00:00:00Z&roles=USER");
  render(<App />);
  const user = userEvent.setup();

  await user.click(await screen.findByRole("button", { name: "Copy text of Anna" }));
  expect(await navigator.clipboard.readText()).toBe(text);                       // user-event gives the page a working clipboard
  expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Copy text of Bob" })).toBeInTheDocument();   // also on a failed job, so the text is not lost
  await waitFor(() => expect(screen.queryByRole("button", { name: "Copied" })).toBeNull(), { timeout: 3000 });

  // The effects panel shows the whole text of the selected clip, with its own copy button.
  expect(screen.getByLabelText("Text of this clip")).toHaveTextContent(text);
  await user.click(screen.getByRole("button", { name: "Copy full text" }));
  expect(await navigator.clipboard.readText()).toBe(text);
});
