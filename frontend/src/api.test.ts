import { ApiError, createJob, fetchAudioUrl, login, setToken, setUnauthorizedHandler, uploadVoice } from "./api";

const reply = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

afterEach(() => { vi.restoreAllMocks(); setToken(null); });

test("login posts to /auth/authenticate and returns the session", async () => {
  const f = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    reply(200, { token: "t1", username: "alice", roles: ["USER"], expirationDate: "2030-01-01T00:00:00Z" }));
  const s = await login("alice", "pw");
  expect(f.mock.calls[0][0]).toBe("/auth/authenticate");
  expect(s).toMatchObject({ token: "t1", username: "alice", roles: ["USER"] });
});

test("wrong password gives a friendly message; admin MFA is explained", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(reply(401)).mockResolvedValueOnce(reply(202, { mfaRequired: true }));
  await expect(login("a", "b")).rejects.toThrow("Wrong username or password.");
  await expect(login("root", "b")).rejects.toThrow(/second step/);
});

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

test("backend error details are shown, including validation lists", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(reply(429, { detail: "You already have 5 jobs waiting." }))
    .mockResolvedValueOnce(reply(422, { detail: [{ msg: "field required" }] }));
  const job = { kind: "preset", voice: "a", text: "x", language: "English" };
  await expect(createJob(job)).rejects.toThrow("You already have 5 jobs waiting.");
  await expect(createJob(job)).rejects.toThrow("field required");
});

test("voice upload sends multipart with the consent flag and no manual content type", async () => {
  const f = vi.spyOn(globalThis, "fetch").mockResolvedValue(reply(201, { id: "v1" }));
  await uploadVoice({ name: "Me", transcript: "hello", consent: true, file: new File(["x"], "a.wav") });
  const init = f.mock.calls[0][1] as RequestInit;
  expect(init.body).toBeInstanceOf(FormData);
  expect((init.body as FormData).get("consent")).toBe("true");
  expect(new Headers(init.headers).get("Content-Type")).toBeNull();
});

test("audio is fetched with auth and turned into a blob url", async () => {
  setToken("abc");
  URL.createObjectURL = vi.fn(() => "blob:x");
  const f = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true, status: 200, blob: async () => new Blob(["RIFF"]) } as unknown as Response);
  expect(await fetchAudioUrl("/api/jobs/1/audio")).toBe("blob:x");
  expect(new Headers((f.mock.calls[0][1] as RequestInit).headers).get("Authorization")).toBe("Bearer abc");
});
