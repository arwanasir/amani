import { describe, expect, it } from "vitest";
import { countsAsCheckIn, waterNudge } from "../worker/nudges";
import { profileInput } from "../worker/schemas";

const at = (hhmm: string) => Date.parse(`2026-12-28T${hhmm}:00.000Z`);
const due = (hhmm: string, everyMin = 60, sent: string[] = []) =>
  waterNudge({ nowMs: at(hhmm), tz: "UTC", workStart: "09:00", workEnd: "17:00", everyMin, sentKeys: new Set(sent) });

describe("water reminders", () => {
  it("is off at 0, and silent before the first interval and outside working hours", () => {
    expect(due("12:00", 0)).toBeNull();
    expect(due("09:59")).toBeNull();
    expect(due("08:00")).toBeNull();
    expect(due("17:00")).toBeNull();
  });

  it("sends one per interval", () => {
    expect(due("10:00")!.key).toBe("water:2026-12-28:1");
    expect(due("10:05", 60, ["water:2026-12-28:1"])).toBeNull();
    expect(due("11:00", 60, ["water:2026-12-28:1"])!.key).toBe("water:2026-12-28:2");
    expect(due("10:00", 90)).toBeNull();
    expect(due("10:30", 90)!.key).toBe("water:2026-12-28:1");
  });

  it("does not use up the daily check-ins", () => {
    expect(["block:a", "water:2026-12-28:1", "reminder:b"].filter(countsAsCheckIn)).toEqual(["block:a"]);
  });

  it("accepts only the offered intervals", () => {
    const base = { roleType: "student", timezone: "UTC", workStart: "09:00", workEnd: "17:00", peakFocus: "morning", tone: "friendly", dailyFocusGoalMin: 120, autonomy: "ask_first" };
    expect(profileInput.safeParse({ ...base, waterEveryMin: 90 }).success).toBe(true);
    expect(profileInput.safeParse({ ...base, waterEveryMin: 1 }).success).toBe(false);
  });
});
