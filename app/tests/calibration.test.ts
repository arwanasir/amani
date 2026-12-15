import { describe, expect, it } from "vitest";
import { MAX_FACTOR, MIN_FACTOR, WINDOW, calibrate, calibrationFactor, calibrationNote } from "../worker/calibration";
import type { Sample } from "../worker/calibration";

const s = (raw: number, actual: number): Sample => ({ raw, actual });

describe("calibrationFactor", () => {
  it("does nothing with fewer than 3 usable samples", () => {
    expect(calibrationFactor([])).toEqual({ factor: 1, n: 0, applied: false });
    expect(calibrationFactor([s(30, 60), s(30, 60)])).toEqual({ factor: 1, n: 2, applied: false });
  });
  it("uses the median ratio, so one outlier does not move it", () => {
    const r = calibrationFactor([s(30, 39), s(30, 36), s(30, 33), s(30, 30), s(30, 120)]);
    expect(r.applied).toBe(true);
    expect(r.factor).toBe(1.2);
    expect(r.n).toBe(5);
  });
  it("gives a factor below 1 for people who overestimate", () => {
    expect(calibrationFactor([s(60, 30), s(60, 30), s(60, 30)]).factor).toBe(0.6);
  });
  it("clamps extreme ratios", () => {
    expect(calibrationFactor([s(10, 100), s(10, 100), s(10, 100)]).factor).toBe(MAX_FACTOR);
    expect(calibrationFactor([s(100, 5), s(100, 5), s(100, 5)]).factor).toBe(MIN_FACTOR);
  });
  it("ignores tasks under 5 minutes on either side", () => {
    const r = calibrationFactor([s(3, 30), s(30, 2), s(30, 45), s(30, 45), s(30, 45)]);
    expect(r.n).toBe(3);
    expect(r.factor).toBe(1.5);
  });
  it("only looks at the latest 20", () => {
    const old = Array.from({ length: 30 }, () => s(30, 60)); // ratio 2
    const recent = Array.from({ length: WINDOW }, () => s(30, 30)); // ratio 1
    const r = calibrationFactor([...old, ...recent]);
    expect(r.n).toBe(WINDOW);
    expect(r.factor).toBe(1);
  });
  it("ignores NaN and infinite values", () => {
    expect(calibrationFactor([s(NaN, 30), s(30, Infinity), s(30, 30)]).applied).toBe(false);
  });
  it("is always within bounds, over many random inputs", () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
    for (let i = 0; i < 500; i++) {
      const n = Math.floor(rnd() * 30);
      const samples = Array.from({ length: n }, () => s(1 + Math.floor(rnd() * 240), Math.floor(rnd() * 400)));
      const r = calibrationFactor(samples);
      expect(r.factor).toBeGreaterThanOrEqual(MIN_FACTOR);
      expect(r.factor).toBeLessThanOrEqual(MAX_FACTOR);
      if (!r.applied) expect(r.factor).toBe(1);
    }
  });
});

describe("calibrate", () => {
  it("rounds up to the 5 minute grid", () => {
    expect(calibrate(20, 1.25)).toBe(25);
    expect(calibrate(20, 1.3)).toBe(30);
    expect(calibrate(30, 1)).toBe(30);
  });
  it("never goes below 5 or above 720", () => {
    expect(calibrate(5, 0.6)).toBe(5);
    expect(calibrate(1, 0.6)).toBe(5);
    expect(calibrate(700, 2)).toBe(720);
  });
});

describe("calibrationNote", () => {
  it("says nothing when nothing changed", () => {
    expect(calibrationNote({ factor: 1, n: 0, applied: false })).toBeNull();
    expect(calibrationNote({ factor: 1, n: 5, applied: true })).toBeNull();
  });
  it("states the factor and the sample size", () => {
    const note = calibrationNote({ factor: 1.25, n: 6, applied: true })!;
    expect(note).toContain("x1.25");
    expect(note).toContain("last 6 finished tasks");
    expect(note).toContain("longer");
  });
});
