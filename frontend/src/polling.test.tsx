import { act, render } from "@testing-library/react";
import { reloadStorage, resetStorage, useStorage } from "./storageStore";
import { usePoll } from "./usePoll";

function Poller({ fn }: { fn: () => Promise<void> }) { usePoll(fn, 5000); return null; }

beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
const pass = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

test("a tick is skipped while the last run is still waiting, and polling goes on once it answers", async () => {
  let answer = () => {};
  const fn = vi.fn(() => new Promise<void>((resolve) => { answer = resolve; }));
  render(<Poller fn={fn} />);
  await pass(20_000);
  expect(fn).toHaveBeenCalledTimes(1);
  answer();
  await pass(5_000);
  expect(fn).toHaveBeenCalledTimes(2);
});

test("a run that never answers does not stop the polling for good", async () => {
  const fn = vi.fn(() => new Promise<void>(() => {}));
  render(<Poller fn={fn} />);
  await pass(65_000);
  expect(fn).toHaveBeenCalledTimes(2);
});

test("a failed run does not hold back the next one", async () => {
  const fn = vi.fn(() => Promise.reject(new Error("no")));
  render(<Poller fn={fn} />);
  await pass(10_000);
  expect(fn).toHaveBeenCalledTimes(3);
});

test("a late storage answer never replaces a newer one, and signing out drops what is on its way", async () => {
  const answers: ((used: number) => void)[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise((resolve) => {
    answers.push((used) => resolve(new Response(JSON.stringify({ used_bytes: used, quota_bytes: 10 }))));
  }));
  let seen: number | undefined;
  function Show() { seen = useStorage()?.used_bytes; return null; }
  render(<Show />);
  void reloadStorage(); void reloadStorage();
  answers[1](2); await pass(0);
  answers[0](1); await pass(0);
  expect(seen).toBe(2);
  void reloadStorage();
  act(() => resetStorage());
  answers[2](3); await pass(0);
  expect(seen).toBeUndefined();
});
