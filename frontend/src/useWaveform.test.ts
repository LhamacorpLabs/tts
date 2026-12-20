import { describe, expect, it } from "vitest";
import { computePeaks } from "./useWaveform";

describe("computePeaks", () => {
  it("takes the peak of each bucket, normalised to 1", () => {
    const s = new Float32Array([0.1, -0.2, 0.4, 0, 0, 0.8, -0.1, 0.05]);
    expect(computePeaks(s, 4)).toEqual([0.25, 0.5, 1, 0.125]);
  });
  it("returns zeros for silence", () => {
    expect(computePeaks(new Float32Array(10), 5)).toEqual([0, 0, 0, 0, 0]);
  });
});
