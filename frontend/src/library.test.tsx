import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";

const config = {
  kinds: ["preset", "clone"], presets: ["aiden"], languages: ["English", "Spanish"], consent_text: "", max_text_chars: 500, max_queued_per_user: 2,
  reference_seconds: { min: 1, max: 30 },
};
const marlowe = { id: "m1", name: "Marlowe", description: "Warm baritone", language: "English", owner: "Carol Q.", visibility: "public", shared_at: "2026-12-01T00:00:00Z", uses: 3, added: false, mine: false };
let library: typeof marlowe[] = [];
let clones: unknown[] = [];
let calls: { url: string; method: string; body?: string }[] = [];

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));

beforeEach(() => {
  localStorage.clear();
  calls = [];
  library = [{ ...marlowe }];
  clones = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = String(input), method = init?.method ?? "GET";
    calls.push({ url, method, body: typeof init?.body === "string" ? init.body : undefined });
    if (url === "/api/me") return json({ id: "1", username: "alice", roles: ["USER"], admin: false, email_verified: true });
    if (url === "/api/config") return json(config);
    if (url === "/api/storage") return json({ used_bytes: 0, quota_bytes: 0 });
    if (url === "/api/voices") return json({ presets: [{ id: "aiden", name: "aiden" }], clones, library: library.filter((v) => v.added) });
    if (url === "/api/queue") return json({ queue: { available: 0, inFlight: 0, delayed: 0 }, gpu: true, loaded: null });
    if (url.startsWith("/api/jobs")) return json([]);
    if (url.startsWith("/api/library") && method === "GET") return json(library);
    const add = url.match(/^\/api\/library\/(.+)\/add$/);
    if (add) { library = library.map((v) => (v.id === add[1] ? { ...v, added: method === "POST" } : v)); return Promise.resolve(new Response(null, { status: 204 })); }
    const share = url.match(/^\/api\/voices\/(.+)\/share$/);
    if (share) return json({ ...(clones[0] as object), visibility: method === "PUT" ? "public" : "private" });
    return json({}, 404);
  });
});
afterEach(() => { vi.restoreAllMocks(); window.history.replaceState(null, "", "/"); });

async function signIn() {
  window.history.replaceState(null, "", "/auth/callback#token=t&username=alice&expires=2999-01-01T00:00:00Z&roles=USER");
  render(<App />);
  return userEvent.setup();
}

test("the Library lists shared voices with their creator, and lets you add one", async () => {
  const user = await signIn();
  await user.click(await screen.findByRole("button", { name: "Voices" }));
  await user.click(await screen.findByRole("button", { name: "Library" }));
  expect(window.location.pathname).toBe("/library");
  const card = (await screen.findByText("Marlowe")).closest("article")!;
  expect(within(card).getByText("by Carol Q.")).toBeInTheDocument();
  expect(within(card).getByText("3 generations")).toBeInTheDocument();

  await user.click(within(card).getByRole("button", { name: "Add to my voices" }));
  await waitFor(() => expect(calls).toContainEqual(expect.objectContaining({ url: "/api/library/m1/add", method: "POST" })));
  expect(await within(card).findByRole("button", { name: "Use in Studio" })).toBeInTheDocument();
});

test("searching asks the server and says when nothing matches", async () => {
  window.history.replaceState(null, "", "/");
  const user = await signIn();
  await user.click(await screen.findByRole("button", { name: "Voices" }));
  await user.click(await screen.findByRole("button", { name: "Library" }));
  library = [];
  await user.type(await screen.findByLabelText("Search the library"), "zzz");
  expect(await screen.findByText("No voices match your search.")).toBeInTheDocument();
  expect(calls.some((c) => c.url === "/api/library?q=zzz")).toBe(true);
});

test("the Library filters to your voices and by language, and sorts", async () => {
  library = [
    { ...marlowe, id: "a", name: "Zed", uses: 1, mine: true },
    { ...marlowe, id: "b", name: "Abe", uses: 9, language: "Spanish" },
    { ...marlowe, id: "c", name: "Mia", uses: 5 },
  ];
  window.history.replaceState(null, "", "/");
  const user = await signIn();
  await user.click(await screen.findByRole("button", { name: "Voices" }));
  await user.click(await screen.findByRole("button", { name: "Library" }));
  const names = () => screen.getAllByRole("article").map((a) => within(a).getAllByText(/^(Zed|Abe|Mia)$/)[0].textContent);
  await screen.findByText("Zed");
  expect(names()).toEqual(["Abe", "Mia", "Zed"]);
  await user.selectOptions(screen.getByLabelText("Sort"), "name");
  expect(names()).toEqual(["Abe", "Mia", "Zed"]);
  await user.click(screen.getByRole("button", { name: /^Spanish/ }));
  expect(names()).toEqual(["Abe"]);
  await user.click(screen.getByRole("button", { name: /^Spanish/ }));
  await user.click(screen.getByRole("button", { name: "Yours" }));
  expect(names()).toEqual(["Zed"]);
  expect(screen.queryByRole("button", { name: "Added" })).not.toBeInTheDocument();
});

test("Share one of yours picks a voice, shares it, and refreshes the Library", async () => {
  clones = [
    { id: "v1", name: "My narration", ref_text: "", created_at: "2026-12-01T00:00:00Z", audio_url: "", peaks: null, visibility: "private", uses: 0 },
    { id: "v2", name: "Already out", ref_text: "", created_at: "2026-12-01T00:00:00Z", audio_url: "", peaks: null, visibility: "public", uses: 2 },
  ];
  window.history.replaceState(null, "", "/");
  const user = await signIn();
  await user.click(await screen.findByRole("button", { name: "Voices" }));
  await user.click(await screen.findByRole("button", { name: "Library" }));
  await user.click(await screen.findByRole("button", { name: "Share one of yours" }));
  const dialog = await screen.findByRole("dialog", { name: "Share a voice" });
  expect(within(dialog).getByRole("button", { name: "Settings: Already out" })).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "Share: My narration" }));
  await user.click(await screen.findByRole("checkbox", { name: /permission/ }));
  await user.click(screen.getByRole("button", { name: "Share voice" }));
  await waitFor(() => expect(calls).toContainEqual(expect.objectContaining({ url: "/api/voices/v1/share", method: "PUT" })));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});

test("a voice you added is in the Studio's All voices list with its creator, and can be pinned to the bar", async () => {
  library = [{ ...marlowe, added: true }];
  const user = await signIn();
  const bar = await screen.findByRole("group", { name: "Voice" });
  expect(within(bar).queryByRole("button", { name: /Marlowe/ })).not.toBeInTheDocument();   // shared voices start out of the bar
  await user.click(screen.getByRole("button", { name: /All voices/ }));
  const dialog = within(await screen.findByRole("dialog", { name: "All voices" }));
  expect(dialog.getByRole("button", { name: /Marlowe.*by Carol Q\./ })).toBeInTheDocument();
  await user.click(dialog.getByRole("switch", { name: "Show Marlowe in bar" }));
  await user.click(dialog.getByRole("button", { name: "Done" }));
  expect(within(bar).getByRole("button", { name: /Marlowe/ })).toBeInTheDocument();
  expect(JSON.parse(localStorage.getItem("tts.voicebar.pins")!)).toContain("clone:m1");
});

test("picking an unpinned voice shows it in the bar, and hiding a pinned voice removes it", async () => {
  library = [{ ...marlowe, added: true }];
  const user = await signIn();
  const bar = await screen.findByRole("group", { name: "Voice" });
  await user.click(screen.getByRole("button", { name: /All voices/ }));
  const dialog = within(await screen.findByRole("dialog", { name: "All voices" }));
  await user.click(dialog.getByRole("button", { name: /Marlowe/ }));
  await user.click(dialog.getByRole("switch", { name: "Show aiden in bar" }));
  await user.click(dialog.getByRole("button", { name: "Done" }));
  expect(within(bar).getByRole("button", { name: /Marlowe/ })).toHaveAttribute("aria-pressed", "true");   // still shown while selected
  expect(within(bar).queryByRole("button", { name: /aiden/ })).not.toBeInTheDocument();
});

test("sharing one of your voices needs the consent box", async () => {
  clones = [{ id: "c1", name: "Studio take", ref_text: "hello", created_at: "2026-12-01T00:00:00Z", audio_url: "/x", peaks: null, visibility: "private" }];
  const user = await signIn();
  await user.click(await screen.findByRole("button", { name: "Voices" }));
  await user.click(await screen.findByRole("button", { name: "Share Studio take" }));
  const dialog = within(screen.getByRole("dialog"));
  const share = dialog.getByRole("button", { name: "Share voice" });
  expect(share).toBeDisabled();
  await user.type(dialog.getByLabelText("Description"), "Warm baritone");
  await user.click(dialog.getByRole("checkbox", { name: /permission/ }));
  await user.click(share);
  await waitFor(() => expect(calls.find((c) => c.method === "PUT")?.body).toBe(
    JSON.stringify({ description: "Warm baritone", language: "English", visibility: "public", consent: true, anonymous: false })));
});

test("a voice card shows its sharing state and keeps rename, export and delete in a menu", async () => {
  clones = [{ id: "c1", name: "Studio take", ref_text: "hello", created_at: "2026-12-01T00:00:00Z", audio_url: "/x", peaks: null, visibility: "public", uses: 1204 }];
  const user = await signIn();
  await user.click(await screen.findByRole("button", { name: "Voices" }));
  expect(await screen.findByText("Public")).toBeInTheDocument();
  expect(screen.getByText("· 1,204 uses")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Sharing settings for Studio take" })).toHaveTextContent("Sharing");
  expect(screen.queryByRole("button", { name: "Delete Studio take" })).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "More actions for Studio take" }));
  expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Rename", "Add picture", "Export", "Delete"]);
  await user.click(screen.getByRole("menuitem", { name: "Delete" }));
  expect(await screen.findByText("Delete this voice?")).toBeInTheDocument();
});

test("a voice with a picture offers to change or remove it", async () => {
  clones = [{ id: "c1", name: "Studio take", ref_text: "hello", created_at: "2026-12-01T00:00:00Z", audio_url: "/x", peaks: null, visibility: "private", image_url: "http://img.test/i1/thumb" }];
  const user = await signIn();
  await user.click(await screen.findByRole("button", { name: "Voices" }));
  expect(await screen.findByText("Private")).toBeInTheDocument();
  expect(document.querySelector("img.avatar")).toHaveAttribute("src", "http://img.test/i1/thumb");
  await user.click(screen.getByRole("button", { name: "More actions for Studio take" }));
  expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Rename", "Change picture", "Remove picture", "Export", "Delete"]);
});

test("Escape closes the voice menu", async () => {
  clones = [{ id: "c1", name: "Studio take", ref_text: "hello", created_at: "2026-12-01T00:00:00Z", audio_url: "/x", peaks: null, visibility: "private" }];
  const user = await signIn();
  await user.click(await screen.findByRole("button", { name: "Voices" }));
  expect(await screen.findByText("Private")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "More actions for Studio take" }));
  expect(screen.getByRole("menu")).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
});
