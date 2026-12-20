import { describe, expect, it } from "vitest";
import { resamplePeaks } from "./ui";

describe("resamplePeaks", () => {
  it("keeps the loudest value of each group, as 0..1", () => {
    expect(resamplePeaks([10, 50, 20, 100, 0, 30, 5, 5], 4)).toEqual([0.5, 1, 0.3, 0.05]);
  });
  it("can draw more bars than it has peaks", () => {
    expect(resamplePeaks([40, 80], 4)).toEqual([0.4, 0.4, 0.8, 0.8]);
  });
});

import { playedBars } from "./ui";
describe("playedBars", () => {
  it("fills whole bars up to the playhead", () => {
    expect(playedBars(10, 0)).toBe(0);
    expect(playedBars(10, 0.35)).toBe(3);
    expect(playedBars(10, 0.3)).toBe(3);
    expect(playedBars(10, 1)).toBe(10);
    expect(playedBars(10, 1.5)).toBe(10);
  });
});
