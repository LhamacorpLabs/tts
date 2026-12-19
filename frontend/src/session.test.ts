import { clearSession, loadSession, saveSession } from "./session";

beforeEach(() => localStorage.clear());

test("a saved session survives a reload; clearing removes it", () => {
  saveSession({ token: "t", username: "a", roles: [], expires: "2999-01-01T00:00:00Z" });
  expect(loadSession()?.token).toBe("t");
  clearSession();
  expect(loadSession()).toBeNull();
});

test("an expired session is dropped", () => {
  saveSession({ token: "t", username: "a", roles: [], expires: "2000-01-01T00:00:00Z" });
  expect(loadSession()).toBeNull();
  expect(localStorage.getItem("tts.session")).toBeNull();
});
