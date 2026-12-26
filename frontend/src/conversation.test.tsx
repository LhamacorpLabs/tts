import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { parseScript } from "./components/ConversationEditor";
import { TONE_PRESETS } from "./tonePresets";
import { speakerColors } from "./ui";

const config = {
  kinds: ["preset", "clone"], presets: ["aiden", "ryan"], languages: ["English"], consent_text: "", max_text_chars: 500, max_queued_per_user: 5,
  max_conversation_chars: 3000, max_conversation_lines: 40, reference_seconds: { min: 1, max: 30 },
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

test("a tone preset fills in the full instruction, for one voice and for a line", async () => {
  const crying = TONE_PRESETS.find((t) => t.name === "Crying")!.instruct;
  const user = await open();
  await user.type(screen.getByRole("textbox", { name: "Text of line 1" }), "Oh no.");
  await user.click(await screen.findByRole("button", { name: "Tone presets for line 1" }));
  await user.click(screen.getByRole("menuitemradio", { name: "Crying" }));
  await user.click(screen.getByRole("button", { name: "Generate" }));
  await user.click(screen.getByRole("button", { name: "Single voice" }));
  await user.type(screen.getByRole("textbox", { name: "Text" }), "Oh no.");
  await user.click(screen.getByRole("button", { name: "Tone presets" }));
  await user.click(screen.getByRole("menuitemradio", { name: "Crying" }));
  expect(screen.getByRole("textbox", { name: "Tone" })).toHaveValue(crying);
  await waitFor(() => expect(screen.getByRole("button", { name: "Generate" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Generate" }));
  expect(posted).toMatchObject([{ lines: [{ instruct: crying }] }, { voice: "aiden", instruct: crying }]);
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

test("a conversation line over the single-voice limit cannot be generated", async () => {
  const user = await open();
  await user.click(screen.getByRole("button", { name: "Paste script" }));
  await user.click(screen.getByRole("textbox", { name: /One line per turn/ }));
  await user.paste(`Ana: ${"a".repeat(501)}`);
  await user.click(screen.getByRole("button", { name: "Replace lines with this" }));
  expect(await screen.findByText("Each line can be at most 500 characters.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Generate" })).toBeDisabled();
});

test("parseScript keeps unnamed rows with the speaker above and ignores times like 10:30", () => {
  expect(parseScript("Ana: We meet at\n10:30 sharp.\n\nBen: Fine.")).toEqual([{ name: "Ana", text: "We meet at 10:30 sharp." }, { name: "Ben", text: "Fine." }]);
});

test("waveform colours go by who speaks first, so speakers never look alike", () => {
  const line = (voice: string, span: [number, number]) => ({ kind: "preset", voice, span });
  // dylan and eric would get nearly the same colour if it came from their names.
  const colors = speakerColors([line("dylan", [0, 0.3]), line("eric", [0.4, 0.6]), line("dylan", [0.7, 1])], 10);
  expect(colors).toEqual(["var(--spk-1)", "var(--spk-1)", "var(--spk-1)", undefined, "var(--spk-2)", "var(--spk-2)", undefined, "var(--spk-1)", "var(--spk-1)", "var(--spk-1)"]);
});

test("each line of the script carries its speaker's colour", async () => {
  const user = await open();
  await user.click(await screen.findByRole("button", { name: "Add line" }));
  const color = (n: number) => screen.getByRole("textbox", { name: `Text of line ${n}` }).parentElement!.style.getPropertyValue("--spk");
  await waitFor(() => expect([color(1), color(2), color(3)]).toEqual(["var(--spk-1)", "var(--spk-2)", "var(--spk-1)"]));
});
