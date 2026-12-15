import { describe, expect, it } from "vitest";
import { schedule } from "../worker/scheduler";
import type { ScheduleInput, SchedTask } from "../worker/scheduler";
import { validatePlan } from "../worker/validator";
import { localToUtc, MIN } from "../worker/time";

const TZ = "Africa/Addis_Ababa";
const DAY = "2026-12-15"; // a Tuesday
const at = (hhmm: string) => localToUtc(DAY, hhmm, TZ);

const task = (id: string, estimateMin: number, extra: Partial<SchedTask> = {}): SchedTask => ({
  id,
  title: `Task ${id}`,
  estimateMin,
  deadline: null,
  priority: 2,
  ...extra,
});

const base = (over: Partial<ScheduleInput> = {}): ScheduleInput => ({
  day: DAY,
  timezone: TZ,
  workStart: "08:00",
  workEnd: "17:00",
  peakFocus: "morning",
  tasks: [],
  commitments: [],
  now: localToUtc("2026-12-14", "20:00", TZ),
  ...over,
});

const taskBlocks = (r: ReturnType<typeof schedule>) => r.blocks.filter((b) => b.kind === "task");

describe("schedule", () => {
  it("lays two tasks out with a break between them", () => {
    const input = base({ tasks: [task("a", 60), task("b", 60)] });
    const r = schedule(input);
    expect(r.blocks.map((b) => [b.kind, b.startsAt, b.endsAt])).toEqual([
      ["task", at("08:00"), at("09:00")],
      ["break", at("09:00"), at("09:10")],
      ["task", at("09:10"), at("10:10")],
    ]);
    expect(r.unscheduled).toEqual([]);
    expect(r.flagged).toBe(false);
    expect(validatePlan(input, r.blocks, r.unscheduled).ok).toBe(true);
  });

  it("splits a long task into blocks of at most 90 minutes", () => {
    const input = base({ tasks: [task("a", 200)] });
    const r = schedule(input);
    const tb = taskBlocks(r);
    expect(tb).toHaveLength(3);
    for (const b of tb) expect(b.endsAt - b.startsAt).toBeLessThanOrEqual(90 * MIN);
    expect(tb.reduce((s, b) => s + (b.endsAt - b.startsAt), 0)).toBe(200 * MIN);
    expect(validatePlan(input, r.blocks, r.unscheduled).ok).toBe(true);
  });

  it("rounds estimates up to 5 minutes", () => {
    const input = base({ tasks: [task("a", 32)] });
    const tb = taskBlocks(schedule(input));
    expect(tb[0].endsAt - tb[0].startsAt).toBe(35 * MIN);
  });

  it("works around fixed commitments", () => {
    const input = base({
      tasks: [task("a", 120)],
      commitments: [
        { id: "c1", title: "Class", daysOfWeek: [0, 1, 2, 3, 4, 5, 6], startTime: "09:00", endTime: "10:00" },
      ],
    });
    const r = schedule(input);
    const commitment = r.blocks.filter((b) => b.kind === "commitment");
    expect(commitment).toHaveLength(1);
    for (const b of taskBlocks(r)) {
      expect(b.endsAt <= at("09:00") || b.startsAt >= at("10:00")).toBe(true);
    }
    expect(taskBlocks(r).reduce((s, b) => s + (b.endsAt - b.startsAt), 0)).toBe(120 * MIN);
    expect(validatePlan(input, r.blocks, r.unscheduled).ok).toBe(true);
  });

  it("ignores commitments on other weekdays", () => {
    const input = base({
      tasks: [task("a", 60)],
      commitments: [{ id: "c1", title: "Gym", daysOfWeek: [0], startTime: "08:00", endTime: "09:00" }],
    });
    const r = schedule(input);
    expect(r.blocks.some((b) => b.kind === "commitment")).toBe(false);
    expect(taskBlocks(r)[0].startsAt).toBe(at("08:00"));
  });

  it("puts a task due soon before a higher-priority task with no deadline", () => {
    const input = base({
      tasks: [task("a", 60, { priority: 1 }), task("b", 60, { deadline: at("12:00") })],
    });
    const r = schedule(input);
    expect(taskBlocks(r)[0].taskId).toBe("b");
    expect(validatePlan(input, r.blocks, r.unscheduled).ok).toBe(true);
  });

  it("flags an urgent task that cannot finish before its deadline, and never drops it silently", () => {
    const input = base({ tasks: [task("a", 600, { deadline: at("12:00") })] });
    const r = schedule(input);
    expect(r.flagged).toBe(true);
    expect(r.unscheduled).toHaveLength(1);
    expect(r.unscheduled[0].taskId).toBe("a");
    expect(r.unscheduled[0].reason).toBe("deadline");
    for (const b of taskBlocks(r)) expect(b.endsAt).toBeLessThanOrEqual(at("12:00"));
    const v = validatePlan(input, r.blocks, r.unscheduled);
    expect(v.ok).toBe(true);
    expect(v.flagged).toBe(true);
    expect(v.urgentUnscheduled).toEqual(["a"]);
  });

  it("does not flag a non-urgent task that does not fit", () => {
    const input = base({ tasks: [task("a", 900, { deadline: null })] });
    const r = schedule(input);
    expect(r.unscheduled).toHaveLength(1);
    expect(r.unscheduled[0].reason).toBe("no_time");
    expect(r.flagged).toBe(false);
  });

  it("never schedules before now", () => {
    const input = base({ tasks: [task("a", 60)], now: at("10:00") });
    const tb = taskBlocks(schedule(input));
    expect(tb[0].startsAt).toBe(at("10:00"));
    const late = base({ tasks: [task("a", 60)], now: at("10:03") });
    expect(taskBlocks(schedule(late))[0].startsAt).toBe(at("10:05"));
  });

  it("schedules nothing when the work day is already over", () => {
    const input = base({ tasks: [task("a", 60)], now: at("17:30") });
    const r = schedule(input);
    expect(taskBlocks(r)).toHaveLength(0);
    expect(r.unscheduled).toEqual([{ taskId: "a", remainingMin: 60, reason: "no_time" }]);
  });

  it("keeps high-priority work for the peak window when other work can fill the morning", () => {
    const tasks = [
      task("h", 60, { priority: 1 }),
      task("l1", 60, { priority: 3 }),
      task("l2", 60, { priority: 3 }),
      task("l3", 60, { priority: 3 }),
      task("l4", 60, { priority: 3 }),
    ];
    const input = base({ tasks, peakFocus: "afternoon" });
    const r = schedule(input);
    const high = taskBlocks(r).find((b) => b.taskId === "h")!;
    expect(high.startsAt).toBeGreaterThanOrEqual(at("12:00"));
    expect(validatePlan(input, r.blocks, r.unscheduled).ok).toBe(true);
  });

  it("is deterministic", () => {
    const input = base({ tasks: [task("a", 45), task("b", 75, { priority: 1 }), task("c", 30, { priority: 3 })] });
    expect(schedule(input)).toEqual(schedule(input));
  });

  it("rejects duplicate ids and non-positive estimates", () => {
    expect(() => schedule(base({ tasks: [task("a", 30), task("a", 30)] }))).toThrow(RangeError);
    expect(() => schedule(base({ tasks: [task("a", 0)] }))).toThrow(RangeError);
    expect(() => schedule(base({ tasks: [task("a", Number.NaN)] }))).toThrow(RangeError);
  });
});
