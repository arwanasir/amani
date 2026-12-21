import { describe, expect, it } from "vitest";
import { decideNudge } from "../worker/nudges";
import type { NudgeInput } from "../worker/nudges";
import { localToUtc } from "../worker/time";

const tz = "Africa/Addis_Ababa";
const L = (t: string) => localToUtc("2026-12-21", t, tz);

const base = (over: Partial<NudgeInput> = {}): NudgeInput => ({
  nowMs: L("08:55"),
  tz,
  workStart: "08:00",
  workEnd: "18:00",
  maxPerDay: 4,
  goalMin: 120,
  sentToday: 0,
  sentKeys: new Set(),
  hasApprovedPlan: true,
  blocks: [{ id: "b1", taskId: "t1", title: "Physics report", startsAtMs: L("09:00"), endsAtMs: L("10:30") }],
  tasks: [{ id: "t1", status: "planned" }],
  sessions: [],
  checkInAtMs: [],
  ...over,
});

describe("decideNudge", () => {
  it("nudges when a block starts within 10 minutes", () => {
    const n = decideNudge(base());
    expect(n).toMatchObject({ key: "block:b1", kind: "block_start" });
    expect(n!.text).toContain("Physics report");
    expect(n!.text).toContain("09:00");
  });
  it("not too early, and never twice", () => {
    expect(decideNudge(base({ nowMs: L("08:40") }))).toBeNull();
    expect(decideNudge(base({ sentKeys: new Set(["block:b1"]) }))).toBeNull();
  });
  it("stays silent outside working hours (quiet hours)", () => {
    const b = base({ nowMs: L("07:55"), workStart: "09:00", blocks: [{ id: "b1", taskId: "t1", title: "X", startsAtMs: L("08:00"), endsAtMs: L("09:00") }] });
    expect(decideNudge(b)).toBeNull();
    expect(decideNudge(base({ nowMs: L("19:00") }))).toBeNull();
  });
  it("respects the daily maximum, and 0 turns nudges off", () => {
    expect(decideNudge(base({ sentToday: 4 }))).toBeNull();
    expect(decideNudge(base({ maxPerDay: 0 }))).toBeNull();
    expect(decideNudge(base({ maxPerDay: 2, sentToday: 1 }))).not.toBeNull();
  });
  it("needs an approved plan for block and behind nudges", () => {
    expect(decideNudge(base({ hasApprovedPlan: false }))).toBeNull();
  });
  it("says you may be behind only with no session, no check-in and an unfinished task", () => {
    const late = base({ nowMs: L("10:50") });
    const n = decideNudge(late);
    expect(n).toMatchObject({ key: "behind:b1", kind: "behind" });
    expect(n!.text).toContain("I'm behind");
    expect(decideNudge({ ...late, tasks: [{ id: "t1", status: "done" }] })).toBeNull();
    expect(decideNudge({ ...late, checkInAtMs: [L("10:00")] })).toBeNull();
    expect(decideNudge({ ...late, sessions: [{ startedAtMs: L("09:05"), endedAtMs: L("09:50"), actualMin: 45, blockedAttempts: 0 }] })).toBeNull();
  });
  it("not behind yet within 15 minutes, nor long after the block", () => {
    expect(decideNudge(base({ nowMs: L("10:40") }))).toBeNull();
    expect(decideNudge(base({ nowMs: L("14:00") }))?.kind).not.toBe("behind");
  });
  it("sends a midday check with real numbers", () => {
    const n = decideNudge(base({ nowMs: L("13:10"), sessions: [{ startedAtMs: L("09:00"), endedAtMs: L("10:00"), actualMin: 60, blockedAttempts: 2 }], hasApprovedPlan: false }));
    expect(n).toMatchObject({ key: "midday:2026-12-21", kind: "midday" });
    expect(n!.text).toContain("60 of your 120");
    expect(n!.text).toContain("50%");
  });
  it("wraps up the day honestly, with and without activity", () => {
    const quiet = decideNudge(base({ nowMs: L("17:40"), hasApprovedPlan: false, sentKeys: new Set(["midday:2026-12-21"]) }));
    expect(quiet).toMatchObject({ kind: "eod" });
    expect(quiet!.text).toContain("no focus time");
    const done = decideNudge(base({ nowMs: L("17:40"), hasApprovedPlan: false, tasks: [{ id: "t1", status: "done" }, { id: "t2", status: "planned" }], sessions: [{ startedAtMs: L("09:00"), endedAtMs: L("10:30"), actualMin: 90, blockedAttempts: 0 }] }));
    expect(done!.kind).toBe("eod");
    expect(done!.text).toContain("90 min");
    expect(done!.text).toContain("1 of 2 tasks");
  });
});
