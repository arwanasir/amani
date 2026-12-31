import { describe, expect, it } from "vitest";
import { zoneMismatch } from "../src/lib/zone";

const now = Date.parse("2026-12-31T03:00:00Z");

describe("device and saved time zone", () => {
  it("shows both clocks when they differ", () => {
    expect(zoneMismatch("America/Los_Angeles", "Africa/Addis_Ababa", now)).toMatchObject({ savedTime: "19:00", deviceTime: "06:00" });
  });

  it("stays quiet when two zone names read the same time", () => {
    expect(zoneMismatch("Africa/Nairobi", "Africa/Addis_Ababa", now)).toBeNull();
  });
});
