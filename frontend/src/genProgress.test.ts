import { describe, expect, it } from "vitest";
import { estimate, newSeen, observe } from "./genProgress";

describe("estimate", () => {
  it("has no honest number before the job is split, or for a single chunk", () => {
    expect(estimate(newSeen(0, 0), 0, 1000)).toBeNull();
    expect(estimate(newSeen(0, 0), 1, 60000)).toBeNull();
  });

  it("is 100 once every chunk is finished", () => {
    expect(estimate(newSeen(4, 0), 4, 0)).toBe(100);
    const s = newSeen(0, 0);
    observe(s, 1, 1000);
    expect(estimate(s, 1, 1000)).toBe(100);
  });

  it("moves inside the current chunk but never claims the next checkpoint", () => {
    const s = newSeen(0, 0);
    const early = estimate(s, 4, 1000)!;
    const late = estimate(s, 4, 600000)!;
    expect(early).toBeGreaterThan(0);
    expect(late).toBeGreaterThan(early);
    expect(late).toBeLessThan(25);
  });

  it("paces itself on the chunks it has seen finish, and never goes backwards", () => {
    const s = newSeen(0, 0);
    observe(s, 2, 4000);                       // two chunks in 4 s: 2 s each
    const a = estimate(s, 8, 4000)!;
    expect(a).toBeCloseTo(25, 5);
    const b = estimate(s, 8, 6000)!;
    expect(b).toBeGreaterThan(a);
    expect(b).toBeLessThan(37.5);
    observe(s, 3, 6500);                        // the server confirms one more
    expect(estimate(s, 8, 6500)!).toBeGreaterThanOrEqual(b);
  });
});
