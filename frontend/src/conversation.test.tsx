import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { parseScript } from "./components/ConversationEditor";
import { speakerColors } from "./ui";

const config = {
  kinds: ["preset", "clone"], presets: ["aiden", "ryan"], languages: ["English"], consent_text: "", max_text_chars: 500, max_queued_per_user: 5,
  conversation_enabled: true, max_conversation_chars: 3000, max_conversation_lines: 40, reference_seconds: { min: 1, max: 30 },
};
let posted: unknown[] = [];
const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));

beforeEach(() => {
  localStorage.clear();
  posted = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = String(input);
    if (url === "/api/me") return json({ id: "1", username: "alice", roles: ["USER"], admin: false, email_verified: true });
    if (url === "/api/config") return json(config);
    if (url === "/api/storage") return json({ used_bytes: 0, quota_bytes: 0 });
    if (url === "/api/voices") return json({ presets: [{ id: "aiden", name: "aiden" }, { id: "ryan", name: "ryan" }], clones: [], library: [] });
    if (url === "/api/queue") return json({ queue: { available: 0, inFlight: 0, delayed: 0 }, gpu: true, loaded: null });
    if (url === "/api/jobs" && init?.method === "POST") { posted.push(JSON.parse(String(init.body))); return json({}, 201); }
    if (url.startsWith("/api/jobs")) return json([]);
    return json({}, 404);
  });
});
afterEach(() => { vi.restoreAllMocks(); window.history.replaceState(null, "", "/"); });

function signIn() {
  window.history.replaceState(null, "", "/auth/callback#token=t&username=alice&expires=2999-01-01T00:00:00Z&roles=USER");
  render(<App />);
}

async function open() {
  signIn();
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Conversation" }));
  return user;
}

test("sends the lines of a conversation, alternating voices until others are picked", async () => {
  const user = await open();
  await user.type(screen.getByRole("textbox", { name: "Text of line 1" }), "Hi there.");
  await user.type(screen.getByRole("textbox", { name: "Tone of line 1" }), "excited");
  await user.type(screen.getByRole("textbox", { name: "Text of line 2" }), "Hello.");
  const generate = screen.getByRole("button", { name: "Generate" });
  await waitFor(() => expect(generate).toBeEnabled());
  await user.click(generate);
  expect(posted).toEqual([{ kind: "conversation", language: "English", gap_seconds: 0.4, lines: [
    { kind: "preset", voice: "aiden", text: "Hi there.", instruct: "excited" },
    { kind: "preset", voice: "ryan", text: "Hello." },
  ] }]);
});

test("a pasted script becomes lines, matching names to voices", async () => {
  const user = await open();
  await user.click(screen.getByRole("button", { name: "Paste script" }));
  await user.type(screen.getByRole("textbox", { name: /One line per turn/ }), "Ryan: One.{Enter}Ana: Two.{Enter}Ryan: Three.");
  await user.click(screen.getByRole("button", { name: "Replace lines with this" }));
  await user.click(screen.getByRole("button", { name: "Generate" }));
  expect((posted[0] as { lines: { voice: string; text: string }[] }).lines.map((l) => [l.voice, l.text]))
    .toEqual([["ryan", "One."], ["ryan", "Two."], ["ryan", "Three."]]);
});

test("accounts without the toggle see only the single-voice editor, even with a conversation draft saved", async () => {
  config.conversation_enabled = false;
  localStorage.setItem("tts.draft", JSON.stringify({ mode: "conversation" }));
  signIn();
  expect(await screen.findByRole("textbox", { name: "Text" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Conversation" })).not.toBeInTheDocument();
  config.conversation_enabled = true;
});

test("parseScript keeps unnamed rows with the speaker above and ignores times like 10:30", () => {
  expect(parseScript("Ana: We meet at\n10:30 sharp.\n\nBen: Fine.")).toEqual([{ name: "Ana", text: "We meet at 10:30 sharp." }, { name: "Ben", text: "Fine." }]);
});

test("each waveform bar takes the colour of whoever speaks there", () => {
  const colors = speakerColors([{ label: "a", span: [0, 0.4] }, { label: "b", span: [0.6, 1] }], 10);
  expect(new Set(colors.slice(0, 4)).size).toBe(1);
  expect(colors[4]).toBeUndefined();
  expect(colors[9]).not.toBe(colors[0]);
});
