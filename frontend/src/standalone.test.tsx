import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";

let signedOut = false;
let needsSetup = false;
let added: { url: string; token: string } | null = null;
const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));

beforeEach(() => {
  localStorage.clear(); signedOut = false; needsSetup = false; added = null;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = String(input), method = init?.method ?? "GET";
    if (url === "/api/mode") return json({ mode: "standalone", setup: needsSetup });
    if (url === "/api/auth/setup") return json({ token: "t", username: "admin", roles: ["ADMIN"], expires: "2999-01-01T00:00:00Z" }, 201);
    if (url === "/api/auth/login") {
      const { password } = JSON.parse(String(init!.body));
      return password === "demo"
        ? json({ token: "t", username: "demo", roles: ["ADMIN"], expires: "2999-01-01T00:00:00Z" })
        : json({ detail: "Wrong username or password." }, 401);
    }
    if (url === "/api/auth/logout") { signedOut = true; return Promise.resolve(new Response(null, { status: 204 })); }
    if (url === "/api/admin/workers" && method === "POST") { added = JSON.parse(String(init!.body)); return json({ id: "w1" }, 201); }
    if (url === "/api/admin/workers") return json([]);
    if (url === "/api/me") return json({ id: "1", username: "demo", roles: ["ADMIN"], admin: true, email_verified: true });
    if (url === "/api/account") return json({ id: "1", username: "demo", displayName: null, avatarUpdatedAt: null });
    if (url === "/api/admin/users" && method === "GET") return json([{ id: "1", username: "demo", display_name: null, role: "ADMIN", disabled: false, created_at: "" }]);
    if (url === "/api/config") return json({ kinds: ["preset"], presets: ["aiden"], languages: ["English"], consent_text: "", max_text_chars: 500, max_queued_per_user: 2, reference_seconds: { min: 1, max: 30 } });
    if (url === "/api/voices") return json({ presets: [{ id: "aiden", name: "aiden" }], clones: [] });
    if (url === "/api/queue") return json({ queue: { available: 0, inFlight: 0, delayed: 0 }, gpu: true, loaded: null });
    if (url.startsWith("/api/jobs")) return json([]);
    return json({}, 404);
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); window.history.replaceState(null, "", "/"); });

test("standalone: sign in with a password, manage users and sign out", async () => {
  render(<App />);
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText("Username"), "demo");
  await user.type(screen.getByLabelText("Password"), "wrong");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Wrong username or password.");
  await user.clear(screen.getByLabelText("Password"));
  await user.type(screen.getByLabelText("Password"), "demo");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  await user.click(await screen.findByRole("button", { name: "Users" }));
  expect(await screen.findByRole("listitem", { name: "demo" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /demo/i, expanded: false }));
  await user.click(screen.getByRole("menuitem", { name: "Sign out" }));
  expect(await screen.findByLabelText("Password")).toBeInTheDocument();
  expect(signedOut).toBe(true);
});

test("standalone: the first visit creates the admin with the setup code", async () => {
  needsSetup = true;
  render(<App />);
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText("Setup code"), "abcd-1234");
  await user.type(screen.getByLabelText("Password"), "password-1");
  await user.type(screen.getByLabelText("Repeat password"), "password-2");
  await user.click(screen.getByRole("button", { name: "Create admin" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("do not match");
  await user.clear(screen.getByLabelText("Repeat password"));
  await user.type(screen.getByLabelText("Repeat password"), "password-1");
  await user.click(screen.getByRole("button", { name: "Create admin" }));
  await user.click(await screen.findByRole("button", { name: "Save and continue" }));
  expect(await screen.findByRole("button", { name: "Users" })).toBeInTheDocument();
  expect(added).toMatchObject({ url: "http://tts-gpu-worker:9000", token: expect.stringMatching(/^[0-9a-f]{64}$/) });
});
