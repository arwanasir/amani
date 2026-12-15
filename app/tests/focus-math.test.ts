import { describe, expect, it } from "vitest";
import { MAX_SESSION_MIN, dayBounds, elapsedMin, sumMinutes } from "../worker/focus-math";
import { HOUR, MIN } from "../worker/time";

describe("elapsedMin", () => {
  it("rounds to whole minutes", () => {
    expect(elapsedMin(0, 25 * MIN)).toBe(25);
    expect(elapsedMin(0, 25 * MIN + 29_000)).toBe(25);
    expect(elapsedMin(0, 25 * MIN + 31_000)).toBe(26);
  });
  it("never goes negative if the clock is odd", () => {
    expect(elapsedMin(10 * MIN, 0)).toBe(0);
  });
  it("caps a session left open overnight", () => {
    expect(elapsedMin(0, 30 * HOUR)).toBe(MAX_SESSION_MIN);
  });
});

describe("sumMinutes", () => {
  it("adds finished sessions and ignores running ones", () => {
    expect(sumMinutes([{ actualMin: 25 }, { actualMin: 40 }, { actualMin: null }])).toBe(65);
    expect(sumMinutes([])).toBe(0);
  });
});

describe("dayBounds", () => {
  it("covers a 24 hour local day in Addis Ababa (UTC+3)", () => {
    const { start, end } = dayBounds("2026-12-15", "Africa/Addis_Ababa");
    expect(new Date(start).toISOString()).toBe("2026-12-14T21:00:00.000Z");
    expect(end - start).toBe(24 * HOUR);
  });
  it("handles a 23 hour day (DST starts) and a 25 hour day (DST ends)", () => {
    const spring = dayBounds("2026-03-08", "America/Los_Angeles");
    expect(spring.end - spring.start).toBe(23 * HOUR);
    const autumn = dayBounds("2026-11-01", "America/Los_Angeles");
    expect(autumn.end - autumn.start).toBe(25 * HOUR);
  });
  it("consecutive days tile with no gap", () => {
    const a = dayBounds("2026-12-31", "Africa/Addis_Ababa");
    const b = dayBounds("2027-01-01", "Africa/Addis_Ababa");
    expect(a.end).toBe(b.start);
  });
});
