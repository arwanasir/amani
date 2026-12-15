import { describe, expect, it } from "vitest";
import type { Block, ScheduleInput, SchedTask, Unscheduled } from "../worker/scheduler";
import { validatePlan } from "../worker/validator";
import type { ViolationCode } from "../worker/validator";
import { localToUtc } from "../worker/time";

const TZ = "Africa/Addis_Ababa";
const DAY = "2026-12-15";
const at = (hhmm: string) => localToUtc(DAY, hhmm, TZ);

const task = (id: string, estimateMin: number, extra: Partial<SchedTask> = {}): SchedTask => ({
  id,
  title: `Task ${id}`,
  estimateMin,
  deadline: null,
  priority: 2,
  ...extra,
});

const input = (tasks: SchedTask[], over: Partial<ScheduleInput> = {}): ScheduleInput => ({
  day: DAY,
  timezone: TZ,
  workStart: "08:00",
  workEnd: "17:00",
  peakFocus: "morning",
  tasks,
  commitments: [],
  now: localToUtc("2026-12-14", "20:00", TZ),
  ...over,
});

const tb = (id: string, from: string, to: string): Block => ({
  kind: "task",
  taskId: id,
  title: `Task ${id}`,
  startsAt: at(from),
  endsAt: at(to),
});
const brk = (from: string, to: string): Block => ({
  kind: "break",
  taskId: null,
  title: "Break",
  startsAt: at(from),
  endsAt: at(to),
});

const codes = (i: ScheduleInput, blocks: Block[], un: Unscheduled[] = []): ViolationCode[] =>
  validatePlan(i, blocks, un).violations.map((v) => v.code);

describe("validatePlan", () => {
  it("accepts a clean plan", () => {
    const i = input([task("a", 60), task("b", 60)]);
    const r = validatePlan(i, [tb("a", "08:00", "09:00"), brk("09:00", "09:10"), tb("b", "09:10", "10:10")], []);
    expect(r.ok).toBe(true);
    expect(r.flagged).toBe(false);
  });

  it("accepts an empty plan with no tasks", () => {
    expect(validatePlan(input([]), [], []).ok).toBe(true);
  });

  it("detects overlapping blocks", () => {
    const i = input([task("a", 60), task("b", 60)]);
    expect(codes(i, [tb("a", "09:00", "10:00"), tb("b", "09:30", "10:30")])).toContain("overlap");
  });

  it("detects work outside working hours", () => {
    const i = input([task("a", 60)]);
    expect(codes(i, [tb("a", "07:00", "08:00")])).toContain("outside_hours");
    expect(codes(i, [tb("a", "16:30", "17:30")])).toContain("outside_hours");
  });

  it("detects a conflict with a fixed commitment", () => {
    const i = input([task("a", 60)], {
      commitments: [{ id: "c", title: "Class", daysOfWeek: [2], startTime: "12:00", endTime: "13:00" }],
    });
    expect(codes(i, [tb("a", "12:00", "13:00")])).toContain("commitment_conflict");
    expect(codes(i, [tb("a", "13:00", "14:00")])).not.toContain("commitment_conflict");
  });

  it("detects a missed deadline", () => {
    const i = input([task("a", 60, { deadline: at("10:00") })]);
    expect(codes(i, [tb("a", "09:30", "10:30")])).toContain("deadline_missed");
    expect(codes(i, [tb("a", "09:00", "10:00")])).not.toContain("deadline_missed");
  });

  it("detects a block that is too long", () => {
    const i = input([task("a", 120)]);
    expect(codes(i, [tb("a", "08:00", "10:00")])).toContain("block_too_long");
  });

  it("detects two task blocks with no break", () => {
    const i = input([task("a", 60), task("b", 60)]);
    expect(codes(i, [tb("a", "08:00", "09:00"), tb("b", "09:00", "10:00")])).toContain("missing_break");
  });

  it("detects a break that is too short", () => {
    const i = input([task("a", 60), task("b", 60)]);
    expect(codes(i, [tb("a", "08:00", "09:00"), brk("09:00", "09:05"), tb("b", "09:05", "10:05")])).toContain(
      "short_break",
    );
  });

  it("detects a block in the past", () => {
    const i = input([task("a", 60)], { now: at("10:00") });
    expect(codes(i, [tb("a", "09:00", "10:00")])).toContain("in_past");
  });

  it("detects an invalid time range", () => {
    const i = input([task("a", 60)]);
    expect(codes(i, [tb("a", "10:00", "09:00")])).toContain("bad_block");
    expect(codes(i, [{ ...tb("a", "09:00", "10:00"), endsAt: Number.NaN }])).toContain("bad_block");
  });

  it("detects a task that was silently dropped or only half scheduled", () => {
    const i = input([task("a", 60), task("b", 60)]);
    expect(codes(i, [tb("a", "08:00", "09:00")])).toContain("task_not_accounted");
    expect(codes(i, [tb("a", "08:00", "09:00"), brk("09:00", "09:10"), tb("b", "09:10", "09:40")])).toContain(
      "task_not_accounted",
    );
  });

  it("detects blocks for tasks that do not exist", () => {
    const i = input([task("a", 60)]);
    expect(codes(i, [tb("a", "08:00", "09:00"), brk("09:00", "09:10"), tb("zzz", "09:10", "10:10")])).toContain(
      "unknown_task",
    );
    expect(codes(i, [tb("a", "08:00", "09:00")], [{ taskId: "zzz", remainingMin: 5, reason: "no_time" }])).toContain(
      "unknown_task",
    );
  });

  it("accepts an urgent task that is left unscheduled, but flags it for the user", () => {
    const i = input([task("a", 60, { deadline: at("10:00") })]);
    const r = validatePlan(i, [], [{ taskId: "a", remainingMin: 60, reason: "no_time" }]);
    expect(r.ok).toBe(true);
    expect(r.flagged).toBe(true);
    expect(r.urgentUnscheduled).toEqual(["a"]);
  });

  it("does not flag a non-urgent task that is left unscheduled", () => {
    const i = input([task("a", 60)]);
    const r = validatePlan(i, [], [{ taskId: "a", remainingMin: 60, reason: "no_time" }]);
    expect(r.ok).toBe(true);
    expect(r.flagged).toBe(false);
  });
});
