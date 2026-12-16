import { describe, expect, it } from "vitest";
import type { ParsedTask } from "../worker/intake.ts";
import { buildDayPlan } from "../worker/plan.ts";
import { localToUtc } from "../worker/time.ts";

const TZ = "Africa/Addis_Ababa";
const DAY = "2026-12-15";
const profile = { timezone: TZ, workStart: "08:00", workEnd: "17:00", peakFocus: "morning" as const };
const now = localToUtc("2026-12-14", "20:00", TZ);

let n = 0;
const newId = () => `id${++n}`;
const pt = (title: string, estimate_min: number, extra: Partial<ParsedTask> = {}): ParsedTask => ({
  title,
  estimate_min,
  deadline_date: null,
  priority: 2,
  start_time: null,
  ...extra,
});

const build = (parsed: ParsedTask[], at = now) =>
  buildDayPlan({ profile, commitments: [], parsed, day: DAY, now: at, newId });

describe("buildDayPlan", () => {
  it("builds a valid plan and explains it", () => {
    const p = build([pt("Report", 120, { deadline_date: "2026-12-18", priority: 1 }), pt("Email", 10)]);
    expect(p.validation.ok).toBe(true);
    expect(p.flagged).toBe(false);
    expect(p.tasks).toHaveLength(2);
    expect(p.explanation).toContain("2 of 2");
  });

  it("turns a fixed-time event into a commitment that tasks avoid", () => {
    const p = build([pt("Gym", 60, { start_time: "10:00" }), pt("Study", 240)]);
    expect(p.tasks.map((t) => t.title)).toEqual(["Study"]); // the gym is not a flexible task
    const gym = p.result.blocks.find((b) => b.kind === "commitment");
    expect(gym?.startsAt).toBe(localToUtc(DAY, "10:00", TZ));
    expect(gym?.endsAt).toBe(localToUtc(DAY, "11:00", TZ));
    expect(p.validation.ok).toBe(true);
  });

  it("treats a deadline in the past as due today, never ignores it", () => {
    const p = build([pt("Overdue", 60, { deadline_date: "2026-12-10" })]);
    expect(p.tasks[0].deadline).toBe(localToUtc(DAY, "23:59", TZ));
    expect(p.result.unscheduled).toEqual([]);
  });

  it("flags an urgent task that does not fit and tells the user instead of dropping it", () => {
    // At 08:00 on the day, a task due 23:59 today is inside the 24-hour window.
    const p = build([pt("Huge", 700, { deadline_date: DAY })], localToUtc(DAY, "08:00", TZ));
    expect(p.flagged).toBe(true);
    expect(p.validation.ok).toBe(true);
    expect(p.result.unscheduled.length).toBe(1);
    expect(p.explanation).toContain("due within 24 hours");
  });

  it("does not flag a non-urgent overflow", () => {
    const p = build([pt("Long", 700)]);
    expect(p.flagged).toBe(false);
    expect(p.result.unscheduled).toHaveLength(1);
  });

  it("handles only fixed events and no flexible tasks", () => {
    const p = build([pt("Meeting", 30, { start_time: "09:00" })]);
    expect(p.tasks).toHaveLength(0);
    expect(p.result.blocks).toHaveLength(1);
    expect(p.validation.ok).toBe(true);
  });
});

describe("buildDayPlan with calibration", () => {
  const cal = { factor: 1.5, n: 6, applied: true };
  const withCal = (parsed: ParsedTask[], calibration = cal) =>
    buildDayPlan({ profile, commitments: [], parsed, day: DAY, now, newId, calibration });

  it("scales flexible tasks, keeps the raw estimate, and says so in the explanation", () => {
    const p = withCal([pt("Essay", 20)]);
    expect(p.tasks[0]).toMatchObject({ estimateMin: 30, rawEstimateMin: 20 });
    expect(p.explanation).toContain("x1.5");
    expect(p.explanation).toContain("last 6 finished tasks");
    expect(p.validation.ok).toBe(true);
  });

  it("never scales a fixed-time event", () => {
    const p = withCal([pt("Gym", 60, { start_time: "10:00" }), pt("Study", 40)]);
    const gym = p.result.blocks.find((b) => b.kind === "commitment")!;
    expect(gym.endsAt - gym.startsAt).toBe(60 * 60_000);
    expect(p.tasks[0]).toMatchObject({ estimateMin: 60, rawEstimateMin: 40 });
  });

  it("changes nothing without enough data", () => {
    const p = withCal([pt("Essay", 20)], { factor: 1, n: 2, applied: false });
    expect(p.tasks[0]).toMatchObject({ estimateMin: 20, rawEstimateMin: 20 });
    expect(p.explanation).not.toContain("adjusted");
  });

  it("no calibration argument behaves as before", () => {
    const p = build([pt("Essay", 20)]);
    expect(p.tasks[0]).toMatchObject({ estimateMin: 20, rawEstimateMin: 20 });
  });
});

describe("buildDayPlan autoSafe (when the autonomy dial may apply a plan without asking)", () => {
  it("is true when everything fits", () => {
    expect(build([pt("Report", 90), pt("Email", 10)]).autoSafe).toBe(true);
  });
  it("is false when an urgent task does not fit", () => {
    const p = build([pt("Huge", 700, { deadline_date: DAY })], localToUtc(DAY, "08:00", TZ));
    expect(p.autoSafe).toBe(false);
  });
  it("is false when any task is left over, even a non-urgent one", () => {
    const p = build([pt("Long", 700)]);
    expect(p.result.unscheduled.length).toBeGreaterThan(0);
    expect(p.autoSafe).toBe(false);
  });
});
