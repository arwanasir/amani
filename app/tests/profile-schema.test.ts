import { describe, expect, it } from "vitest";
import { profileInput } from "../worker/schemas";

const valid = {
  roleType: "student",
  timezone: "Africa/Addis_Ababa",
  workStart: "08:00",
  workEnd: "18:00",
  peakFocus: "morning",
  tone: "friendly",
  dailyFocusGoalMin: 120,
  autonomy: "ask_first",
};

describe("profileInput", () => {
  it("accepts a valid profile", () => {
    expect(profileInput.safeParse(valid).success).toBe(true);
  });

  it("trims HH:MM:SS to HH:MM", () => {
    const r = profileInput.parse({ ...valid, workStart: "08:00:00" });
    expect(r.workStart).toBe("08:00");
  });

  it("drops unknown keys (no mass assignment of user_id)", () => {
    const r = profileInput.parse({ ...valid, userId: "someone-else", user_id: "x" });
    expect(r).not.toHaveProperty("userId");
    expect(r).not.toHaveProperty("user_id");
  });

  it.each([
    ["bad role", { roleType: "king" }],
    ["bad timezone", { timezone: "Mars/Olympus" }],
    ["bad time", { workStart: "25:00" }],
    ["end before start", { workStart: "18:00", workEnd: "08:00" }],
    ["goal too small", { dailyFocusGoalMin: 5 }],
    ["goal not an integer", { dailyFocusGoalMin: 30.5 }],
    ["bad autonomy", { autonomy: "yolo" }],
  ])("rejects %s", (_name, patch) => {
    expect(profileInput.safeParse({ ...valid, ...patch }).success).toBe(false);
  });
});
