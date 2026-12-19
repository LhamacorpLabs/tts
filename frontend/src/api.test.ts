import { ApiError, createJob, setToken, setUnauthorizedHandler } from "./api";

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

