import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import EffectsPanel from "./components/EffectsPanel";
import { Job } from "./api";

const job: Job = { id: "j1", kind: "preset", voice: "aiden", voice_label: "aiden", text: "Hello there", language: "English", instruct: null, state: "done",
  error: null, duration_seconds: 3, created_at: "", owner: "alice", progress: { done: 1, total: 1 }, audio_url: "/api/jobs/j1/audio" };
let saved: { id: string; name: string; settings: Record<string, unknown>; created_at: string }[] = [];

beforeEach(() => {
  saved = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
    const body = String(input) === "/api/effect-presets" ? saved : {};
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }));
  });
});
afterEach(() => vi.restoreAllMocks());

test("built-in presets set the sliders, and the chip lights up while they match", async () => {
  const user = userEvent.setup();
  render(<EffectsPanel job={job} onClose={() => {}} />);
  const warm = await screen.findByRole("button", { name: "Warm" });
  await user.click(warm);
  expect(screen.getByLabelText(/Speed/)).toHaveValue("0.95");
  expect(screen.getByLabelText(/Bass/)).toHaveValue("4");
  expect(warm).toHaveAttribute("aria-pressed", "true");
  await user.click(screen.getByRole("button", { name: "Telephone" }));
  expect(screen.getByRole("button", { name: "Telephone filter" })).toHaveAttribute("aria-pressed", "true");
  expect(warm).toHaveAttribute("aria-pressed", "false");
  await user.click(within(screen.getByRole("group", { name: "Effect presets" })).getByRole("button", { name: "Original" }));
  expect(screen.getByLabelText(/Speed/)).toHaveValue("1");
});

test("a saved preset with the same name replaces the built-in one", async () => {
  saved = [{ id: "p1", name: "warm", settings: { speed: 1.2, pitch: 0, bass: 0, treble: 0, reverb: 0, room_size: 0.4, compress: false, telephone: false, volume: 0 }, created_at: "" }];
  const user = userEvent.setup();
  render(<EffectsPanel job={job} onClose={() => {}} />);
  await waitFor(() => expect(screen.getAllByRole("button", { name: /^warm$/i })).toHaveLength(1));
  await user.click(screen.getByRole("button", { name: "warm" }));
  expect(screen.getByLabelText(/Speed/)).toHaveValue("1.2");
});

test("Save as new clip keeps the current effects as a clip of their own", async () => {
  const user = userEvent.setup();
  const calls: { url: string; body: unknown }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = String(input);
    if (init?.method === "POST") calls.push({ url, body: JSON.parse(String(init.body)) });
    const body = url === "/api/effect-presets" ? [] : url.endsWith("/effects-clip") ? { ...job, id: "j2" } : {};
    return Promise.resolve(new Response(JSON.stringify(body), { status: url.endsWith("/effects-clip") ? 201 : 200, headers: { "Content-Type": "application/json" } }));
  });
  const onSaved = vi.fn();
  render(<EffectsPanel job={job} onClose={() => {}} onSaved={onSaved} />);
  const save = await screen.findByRole("button", { name: "Save as new clip" });
  expect(save).toBeDisabled();                                    // nothing to keep while the clip is unchanged
  await user.click(screen.getByRole("button", { name: "Warm" }));
  await user.click(save);
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ id: "j2" })));
  expect(calls).toContainEqual({ url: "/api/jobs/j1/effects-clip", body: expect.objectContaining({ speed: 0.95, bass: 4 }) });
  expect(await screen.findByText(/Saved to your history/)).toBeInTheDocument();
});

test("the preview renders by itself once the effects have settled, and only when something changed", async () => {
  const user = userEvent.setup();
  const rendered: unknown[] = [];
  URL.createObjectURL = () => "blob:fx"; URL.revokeObjectURL = () => {};
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    if (String(input).endsWith("/render")) rendered.push(JSON.parse(String(init?.body)));
    return Promise.resolve(new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } }));
  });
  render(<EffectsPanel job={job} onClose={() => {}} />);
  expect(screen.getByRole("button", { name: "With effects" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Warm" }));
  await user.click(screen.getByRole("button", { name: "Cathedral" }));
  expect(screen.getByRole("button", { name: "Updating…" })).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("button", { name: "With effects" })).toBeEnabled(), { timeout: 2000 });
  expect(rendered).toEqual([expect.objectContaining({ reverb: 0.8 })]);   // one rendering, for where it ended up
});

test("a preset of your own is named and saved from the styles grid", async () => {
  const user = userEvent.setup();
  render(<EffectsPanel job={job} onClose={() => {}} />);
  expect(screen.queryByLabelText("Preset name")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "+ Save" }));
  await user.type(screen.getByLabelText("Preset name"), "Radio");
  expect(screen.getByRole("button", { name: "Save preset" })).toBeEnabled();
});
