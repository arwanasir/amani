import { describe, expect, it } from "vitest";
import { dayOfWeek, localDay, localToUtc, roundDown, roundUp, sentence } from "../worker/time";

describe("localToUtc", () => {
  it("Addis Ababa is UTC+3 all year", () => {
    expect(localToUtc("2026-12-15", "08:00", "Africa/Addis_Ababa")).toBe(Date.UTC(2026, 11, 15, 5, 0));
    expect(localToUtc("2026-07-01", "00:00", "Africa/Addis_Ababa")).toBe(Date.UTC(2026, 5, 30, 21, 0));
  });

  it("handles a half-hour and a 45-minute offset", () => {
    expect(localToUtc("2026-12-15", "08:00", "Asia/Kolkata")).toBe(Date.UTC(2026, 11, 15, 2, 30));
    expect(localToUtc("2026-12-15", "08:00", "Asia/Kathmandu")).toBe(Date.UTC(2026, 11, 15, 2, 15));
  });

  it("follows daylight saving in New York", () => {
    expect(localToUtc("2026-03-07", "12:00", "America/New_York")).toBe(Date.UTC(2026, 2, 7, 17, 0)); // EST
    expect(localToUtc("2026-03-08", "12:00", "America/New_York")).toBe(Date.UTC(2026, 2, 8, 16, 0)); // EDT
    expect(localToUtc("2026-11-01", "12:00", "America/New_York")).toBe(Date.UTC(2026, 10, 1, 17, 0)); // EST again
  });

  it("rejects garbage", () => {
    expect(() => localToUtc("2026-12-15", "xx:yy", "UTC")).toThrow(RangeError);
  });
});

describe("dayOfWeek", () => {
  it("returns 0 for Sunday", () => {
    expect(dayOfWeek("2026-12-13")).toBe(0);
    expect(dayOfWeek("2026-12-15")).toBe(2);
  });
});

describe("localDay", () => {
  it("uses the user's timezone for the day boundary", () => {
    const t = Date.UTC(2026, 11, 15, 22, 0); // 01:00 on the 16th in Addis
    expect(localDay(t, "Africa/Addis_Ababa")).toBe("2026-12-16");
    expect(localDay(t, "UTC")).toBe("2026-12-15");
  });
});

describe("rounding", () => {
  it("rounds to the grid", () => {
    expect(roundUp(7, 5)).toBe(10);
    expect(roundUp(10, 5)).toBe(10);
    expect(roundDown(9, 5)).toBe(5);
    expect(roundDown(10, 5)).toBe(10);
  });
});

it("ends a reminder text with one mark, never two", () => {
  expect([sentence("Drink water!"), sentence("call mom"), sentence("why? ")]).toEqual(["Drink water!", "call mom.", "why?"]);
});
