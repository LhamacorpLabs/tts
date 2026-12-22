import { ApiError, UNAVAILABLE_MESSAGE, createJob, getQueue, getVoices, isBackendDown, isUnavailable, setToken, setUnauthorizedHandler } from "./api";

const reply = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

afterEach(() => { vi.restoreAllMocks(); setToken(null); });

test("backend calls carry the bearer token and JSON content type", async () => {
  setToken("abc");
  const f = vi.spyOn(globalThis, "fetch").mockResolvedValue(reply(201, { id: "j1" }));
  await createJob({ kind: "preset", voice: "aiden", text: "hi", language: "English" });
  const [path, init] = f.mock.calls[0];
  const headers = new Headers((init as RequestInit).headers);
  expect(path).toBe("/api/jobs");
  expect(headers.get("Authorization")).toBe("Bearer abc");
  expect(headers.get("Content-Type")).toBe("application/json");
});

test("a 401 from the backend signs the user out", async () => {
  const out = vi.fn();
  setUnauthorizedHandler(out);
  vi.spyOn(globalThis, "fetch").mockResolvedValue(reply(401));
  await expect(createJob({ kind: "preset", voice: "a", text: "x", language: "English" })).rejects.toBeInstanceOf(ApiError);
  expect(out).toHaveBeenCalled();
});


test("a 502 or a network failure is reported as the backend restarting, not as a raw gateway error", async () => {
  const f = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("<html>502 Bad Gateway</html>", { status: 502 }));
  await expect(getQueue()).rejects.toMatchObject({ status: 503, message: UNAVAILABLE_MESSAGE });
  expect(isBackendDown()).toBe(true);
  f.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await expect(getQueue()).rejects.toSatisfy(isUnavailable);
  f.mockResolvedValueOnce(reply(200, {}));
  await getQueue();
  expect(isBackendDown()).toBe(false);
});

test("your voices come back ordered by name, ignoring case and accents", async () => {
  const clones = ["zoe", "Voice 10", "Bruno", "Álvaro", "Voice 2", "anna"].map((name) => ({ id: name, name }));
  vi.spyOn(globalThis, "fetch").mockResolvedValue(reply(200, { presets: [], clones }));
  expect((await getVoices()).clones.map((c) => c.name)).toEqual(["Álvaro", "anna", "Bruno", "Voice 2", "Voice 10", "zoe"]);
});
