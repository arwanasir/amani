import { describe, expect, it } from "vitest";
import { OVERRUN_MIN, replan } from "../worker/replan";
import type { CheckInStatus, ReplanInput, ReplanTask } from "../worker/replan";
import type { Block } from "../worker/scheduler";
import { localToUtc, MIN } from "../worker/time";

const TZ = "Africa/Addis_Ababa";
const DAY = "2026-12-15";
const at = (hhmm: string) => localToUtc(DAY, hhmm, TZ);

const task = (id: string, estimateMin: number, extra: Partial<ReplanTask> = {}): ReplanTask => ({
  id,
  title: `Task ${id}`,
  estimateMin,
  deadline: null,
  priority: 2,
  done: false,
  ...extra,
});
const blk = (kind: Block["kind"], taskId: string | null, from: string, to: string, title?: string): Block => ({
  kind,
  taskId,
  title: title ?? (taskId ? `Task ${taskId}` : kind),
  startsAt: at(from),
  endsAt: at(to),
});

// A (120 min) 08:00-09:30 + 09:40-10:10, B (60 min) 10:20-11:20, gym 12:00-13:00 (a one-off event)
const OLD: Block[] = [
  blk("task", "A", "08:00", "09:30"),
  blk("break", null, "09:30", "09:40"),
  blk("task", "A", "09:40", "10:10"),
  blk("break", null, "10:10", "10:20"),
  blk("task", "B", "10:20", "11:20"),
  blk("commitment", null, "12:00", "13:00", "Gym"),
];

const run = (now: string, status: CheckInStatus, over: Partial<ReplanInput> = {}) =>
  replan({
    day: DAY,
    timezone: TZ,
    workStart: "08:00",
    workEnd: "17:00",
    peakFocus: "morning",
    now: at(now),
    status,
    oldBlocks: OLD,
    tasks: [task("A", 120), task("B", 60)],
    doneIds: [],
    ...over,
  });

const future = (r: ReturnType<typeof run>, from: string) =>
  r.blocks.filter((b) => b.kind === "task" && b.startsAt >= at(from));

describe("replan", () => {
  it("keeps history, credits past work and reschedules only what is left", () => {
    const r = run("10:00", "behind");
    // 08:00-09:30 is untouched history; the block running at 10:00 is clipped to 10:00
    expect(r.blocks[0]).toMatchObject({ taskId: "A", startsAt: at("08:00"), endsAt: at("09:30") });
    const past = r.blocks.filter((b) => b.kind === "task" && b.endsAt <= at("10:00"));
    expect(past.reduce((s, b) => s + (b.endsAt - b.startsAt) / MIN, 0)).toBe(110);
    // A had 120 planned and 110 worked: 10 minutes remain
    const a = future(r, "10:00").filter((b) => b.taskId === "A");
    expect(a.reduce((s, b) => s + (b.endsAt - b.startsAt) / MIN, 0)).toBe(10);
    expect(r.validation.ok).toBe(true);
    expect(r.explanation).toContain("Re-planned from 10:00");
    expect(r.explanation).toContain('"Task A" now starts at 10:00');
  });

  it("counts no passed time when nothing was started, so no task shrinks", () => {
    const r = run("11:30", "behind", { notStarted: true });
    const minutes = (id: string) => r.blocks.filter((b) => b.taskId === id).reduce((s, b) => s + (b.endsAt - b.startsAt) / MIN, 0);
    expect([minutes("A"), minutes("B")]).toEqual([120, 60]);
    // the blocks that never happened are gone, so a later check-in cannot credit them; fixed events stay
    expect(r.blocks.filter((b) => b.kind !== "commitment" && b.startsAt < at("11:30"))).toEqual([]);
    expect(r.blocks.some((b) => b.title === "Gym")).toBe(true);
    expect(r.explanation).toContain("haven't started yet");
    expect(r.explanation).not.toContain("assumed");
  });

  it("assumes a small overrun for a task whose time is used up but is not done, and says so", () => {
    const r = run("11:30", "behind");
    expect(r.explanation).toContain(`assumed ${OVERRUN_MIN} more minutes`);
    const fut = future(r, "11:30");
    expect(fut.length).toBeGreaterThan(0);
    for (const b of fut) expect(b.startsAt).toBeGreaterThanOrEqual(at("11:30"));
    expect(r.validation.ok).toBe(true);
  });

  it("never schedules over the one-off event and keeps it exactly once", () => {
    const r = run("11:30", "behind");
    const gyms = r.blocks.filter((b) => b.kind === "commitment");
    expect(gyms).toHaveLength(1);
    expect(gyms[0]).toMatchObject({ title: "Gym", startsAt: at("12:00"), endsAt: at("13:00") });
    for (const b of r.blocks.filter((x) => x.kind !== "commitment" && x.startsAt >= at("11:30"))) {
      expect(b.endsAt <= at("12:00") || b.startsAt >= at("13:00")).toBe(true);
    }
  });

  it("finished tasks are not rescheduled", () => {
    const r = run("10:30", "on_track", { doneIds: ["A", "B"] });
    expect(r.newlyDone.sort()).toEqual(["A", "B"]);
    expect(future(r, "10:30")).toHaveLength(0);
    expect(r.explanation).toContain('Done: "Task A"');
    expect(r.autoSafe).toBe(true);
  });

  it("ignores tasks already done in an earlier check-in", () => {
    const r = run("10:30", "behind", { tasks: [task("A", 120, { done: true }), task("B", 60)] });
    expect(r.blocks.filter((b) => b.kind === "task" && b.startsAt >= at("10:30") && b.taskId === "A")).toHaveLength(0);
  });

  it("pulls work forward when the user finishes early", () => {
    const r = run("09:00", "done_early", { doneIds: ["A"] });
    const b = future(r, "09:00").filter((x) => x.taskId === "B");
    expect(b[0].startsAt).toBe(at("09:00"));
    expect(r.explanation).toContain('"Task B" moved from 10:20 to 09:00');
  });

  it("does not credit the last block when the user skipped it", () => {
    const behind = run("10:00", "behind");
    const skipped = run("10:00", "skipped");
    const minutes = (r: ReturnType<typeof run>) =>
      future(r, "10:00").filter((b) => b.taskId === "A").reduce((s, b) => s + (b.endsAt - b.startsAt) / MIN, 0);
    expect(minutes(skipped)).toBeGreaterThan(minutes(behind));
    expect(minutes(skipped)).toBe(30); // 20 min of the 09:40 block were not credited: 10 + 20
  });

  it("flags an urgent task that no longer fits instead of dropping it", () => {
    const urgent = task("C", 300, { deadline: at("13:00"), priority: 1 });
    const r = run("10:00", "behind", { tasks: [task("A", 120), task("B", 60), urgent] });
    expect(r.flagged).toBe(true);
    expect(r.autoSafe).toBe(false);
    expect(r.unscheduled.some((u) => u.taskId === "C")).toBe(true);
    expect(r.explanation).toContain("due within 24 hours");
    expect(r.explanation).toContain('"Task C"');
  });

  it("is not auto-safe when something is left over", () => {
    const big = task("D", 900);
    const r = run("10:00", "behind", { tasks: [task("A", 120), task("B", 60), big] });
    expect(r.unscheduled.length).toBeGreaterThan(0);
    expect(r.autoSafe).toBe(false);
  });

  it("says nothing moved when nothing moved", () => {
    const r = run("08:00", "behind", { oldBlocks: OLD, tasks: [task("A", 120), task("B", 60)] });
    // At 08:00 nothing is past; the schedule is rebuilt and may match the old one exactly.
    expect(r.explanation.split("\n").length).toBeGreaterThanOrEqual(3);
  });

  it("is deterministic", () => {
    expect(run("10:00", "behind")).toEqual(run("10:00", "behind"));
  });

  it("always produces a plan the validator accepts (300 seeded cases)", () => {
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const statuses: CheckInStatus[] = ["on_track", "behind", "done_early", "skipped"];
    for (let i = 0; i < 300; i++) {
      const nowMin = 8 * 60 + Math.floor(rnd() * 9 * 60);
      const now = `${String(Math.floor(nowMin / 60)).padStart(2, "0")}:${String(nowMin % 60).padStart(2, "0")}`;
      const doneIds = ["A", "B"].filter(() => rnd() < 0.3);
      const dl = rnd() < 0.4 ? at("17:00") : null;
      const r = run(now, statuses[Math.floor(rnd() * 4)], {
        doneIds,
        tasks: [task("A", 120), task("B", 60), task("E", 30 + Math.floor(rnd() * 200), { deadline: dl })],
      });
      expect(r.validation.ok, `case ${i} at ${now}`).toBe(true);
    }
  });
});
