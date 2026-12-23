import { describe, expect, it } from "vitest";
import { actionLabel, briefing, nextWatch, planChanges } from "../worker/home";
import type { HomeBlock } from "../worker/home";
import type { NudgeInput } from "../worker/nudges";
import { localToUtc } from "../worker/time";

const tz = "Africa/Addis_Ababa";
const L = (t: string) => localToUtc("2026-12-21", t, tz);
const iso = (t: string) => new Date(L(t)).toISOString();
const block = (taskId: string, title: string, from: string, to: string): HomeBlock => ({ kind: "task", taskId, title, startsAt: iso(from), endsAt: iso(to) });

describe("planChanges", () => {
  const approved = [block("a", "Report", "09:00", "10:00"), block("b", "Email", "10:15", "10:45"), block("c", "Gym", "11:00", "12:00")];

  it("lists moved, added and removed tasks", () => {
    const proposed = [block("a", "Report", "10:30", "11:30"), block("c", "Gym", "11:00", "12:00"), block("d", "Call", "13:00", "13:30")];
    expect(planChanges(approved, proposed, new Set(), L("10:30"))).toEqual([
      { kind: "removed", title: "Email", from: iso("10:15"), to: null },
      { kind: "moved", title: "Report", from: iso("09:00"), to: iso("10:30") },
      { kind: "added", title: "Call", from: null, to: iso("13:00") },
    ]);
  });
  it("lists the running task when its remainder moves later", () => {
    const proposed = [block("a", "Report", "09:00", "09:30"), block("b", "Email", "09:30", "10:00"), block("a", "Report", "10:00", "10:30"), block("c", "Gym", "11:00", "12:00")];
    expect(planChanges(approved, proposed, new Set(), L("09:25"))).toEqual([
      { kind: "moved", title: "Email", from: iso("10:15"), to: iso("09:30") },
      { kind: "moved", title: "Report", from: iso("09:00"), to: iso("10:00") },
    ]);
  });
  it("does not call a finished task removed, and ignores breaks", () => {
    const rest: HomeBlock = { kind: "break", taskId: null, title: "Break", startsAt: iso("10:00"), endsAt: iso("10:15") };
    expect(planChanges([...approved, rest], approved.slice(1), new Set(["a"]), L("10:00"))).toEqual([]);
  });
});

const input = (over: Partial<NudgeInput> = {}): NudgeInput => ({
  nowMs: L("08:00"),
  tz,
  workStart: "08:00",
  workEnd: "18:00",
  maxPerDay: 4,
  goalMin: 120,
  sentToday: 0,
  sentKeys: new Set(),
  hasApprovedPlan: true,
  blocks: [{ id: "b1", taskId: "t1", title: "Report", startsAtMs: L("09:00"), endsAtMs: L("10:30") }],
  tasks: [{ id: "t1", status: "scheduled" }],
  sessions: [],
  checkInAtMs: [],
  ...over,
});

describe("nextWatch", () => {
  it("names the next block start, ten minutes early", () => {
    expect(nextWatch(input(), null)).toEqual({ at: iso("08:50"), kind: "block_start", title: "Report" });
  });
  it("then the check after a block with nothing logged", () => {
    expect(nextWatch(input({ nowMs: L("09:30") }), null)).toEqual({ at: iso("10:45"), kind: "behind", title: "Report" });
  });
  it("prefers an earlier reminder", () => {
    expect(nextWatch(input(), { text: "Call mom", remindAtMs: L("08:20") })).toEqual({ at: iso("08:20"), kind: "reminder", title: "Call mom" });
  });
  it("promises no nudge when nudges are off or used up", () => {
    expect(nextWatch(input({ maxPerDay: 0 }), null)).toBeNull();
    expect(nextWatch(input({ sentToday: 4 }), null)).toBeNull();
  });
});

describe("actionLabel", () => {
  const row = (kind: string, inp: unknown, output: unknown, status = "ok") => ({ kind, status, input: inp, output });
  it("puts real changes in plain words", () => {
    expect(actionLabel(row("schedule", {}, { planId: "p", tasks: 3 }))).toBe("Planned 3 tasks for your OK");
    expect(actionLabel(row("replan", {}, { planId: "p", autoApplied: true }))).toBe("Re-planned the rest of your day and applied it");
    expect(actionLabel(row("reminder", { event: "set" }, { text: "call mom" }))).toBe("Set a reminder: call mom");
    expect(actionLabel(row("settings", { area: "memory" }, { saved: "exam_date" }))).toBe("Remembered: exam_date");
    expect(actionLabel(row("settings", { area: "profile" }, { work_start: "09:00", work_end: "17:00" }))).toBe("Updated working hours");
  });
  it("says nothing for failures, chat rows and refused approvals", () => {
    expect(actionLabel(row("schedule", {}, { planId: "p" }, "failed"))).toBeNull();
    expect(actionLabel(row("chat", {}, { reply: "Done!" }))).toBeNull();
    expect(actionLabel(row("command", { command: "plan_card_approve" }, { reply: "That plan isn't waiting for a decision any more." }))).toBeNull();
  });
});

describe("briefing", () => {
  const blocks = [block("a", "Report", "09:00", "10:00"), block("b", "Email", "10:15", "10:45")];
  const hhmm = (ms: number) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(ms);
  const who = { name: "Sara", part: "morning" };
  it("says what is on now, or what is next", () => {
    expect(briefing(blocks, "approved", who, L("09:30"), hhmm)).toBe('Good morning, Sara. 2 tasks are left today. Right now it is "Report", until 10:00.');
    expect(briefing(blocks, "approved", who, L("10:05"), hhmm)).toBe('Good morning, Sara. One task is left today. Next is "Email" at 10:15.');
  });
  it("asks for the OK on a proposal, and steps aside when nothing is left", () => {
    expect(briefing(blocks, "proposed", who, L("08:00"), hhmm)).toContain("waiting for your OK");
    expect(briefing(blocks, "approved", who, L("11:00"), hhmm)).toBeNull();
  });
});
