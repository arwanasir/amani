import { describe, expect, it } from "vitest";
import { followUpQuestions, isSkip, makeCard, mergeText, planSummary, questionsText } from "../worker/chat-plan";
import type { PlanBody } from "../worker/day-service";
import type { ParsedTask } from "../worker/intake";

const task = (over: Partial<ParsedTask> = {}): ParsedTask => ({
  title: "Write report",
  estimate_min: 60,
  deadline_date: null,
  priority: 2,
  start_time: null,
  estimate_guessed: false,
  ...over,
});

describe("followUpQuestions", () => {
  it("asks nothing when durations and timing are known", () => {
    expect(followUpQuestions([task({ deadline_date: "2026-12-21" })])).toEqual([]);
  });
  it("asks about a guessed duration, naming at most two tasks", () => {
    const qs = followUpQuestions([
      task({ title: "A", estimate_guessed: true, deadline_date: "2026-12-21" }),
      task({ title: "B", estimate_guessed: true }),
      task({ title: "C", estimate_guessed: true }),
    ]);
    expect(qs).toHaveLength(1);
    expect(qs[0]).toContain('"A" and "B"');
    expect(qs[0]).not.toContain('"C"');
  });
  it("asks about timing only when no task has a deadline or fixed time", () => {
    expect(followUpQuestions([task()])).toHaveLength(1);
    expect(followUpQuestions([task({ start_time: "18:00" })])).toEqual([]);
  });
  it("never asks more than two questions", () => {
    expect(followUpQuestions([task({ estimate_guessed: true })])).toHaveLength(2);
  });
  it("a fixed-time event with a guessed length is not asked about", () => {
    expect(followUpQuestions([task({ estimate_guessed: true, start_time: "18:00" })])).toEqual([]);
  });
});

describe("text helpers", () => {
  it("recognises skip answers", () => {
    for (const s of ["skip", "No", "nope.", "that's all", "Skip, plan it now", "plan it now"]) expect(isSkip(s), s).toBe(true);
    for (const s of ["2 hours", "due Friday", "no wait, the report is due today"]) expect(isSkip(s), s).toBe(false);
  });
  it("numbers two questions and mentions Skip", () => {
    const t = questionsText(["a?", "b?"]);
    expect(t).toContain("1. a?");
    expect(t).toContain("2. b?");
    expect(t).toContain("Skip");
    expect(questionsText(["only?"])).not.toContain("1.");
  });
  it("merges the user's detail into the original text and stays within the cap", () => {
    expect(mergeText("plan A", "it takes 2h", false)).toContain("More details from the user: it takes 2h");
    expect(mergeText("plan A", "move gym", true)).toContain("Change requested by the user: move gym");
    expect(mergeText("x".repeat(1990), "y".repeat(100), false).length).toBe(2000);
  });
});

const body = (over: Partial<PlanBody> = {}): PlanBody => ({
  plan: { id: "p1", day: "2026-12-21", status: "proposed", flagged: false, explanation: "why" },
  blocks: [
    { kind: "task", taskId: "t1", title: "Report", startsAt: "2026-12-21T08:00:00Z", endsAt: "2026-12-21T09:30:00Z" },
    { kind: "break", taskId: null, title: "Break", startsAt: "2026-12-21T09:30:00Z", endsAt: "2026-12-21T09:45:00Z" },
    { kind: "commitment", taskId: null, title: "Gym", startsAt: "2026-12-21T15:00:00Z", endsAt: "2026-12-21T16:00:00Z" },
  ],
  unscheduled: [],
  autoApplied: false,
  ...over,
});

describe("planSummary and card", () => {
  it("describes what was saved and says nothing is applied before approval", () => {
    const t = planSummary(body(), "ask_first");
    expect(t).toContain("Monday");
    expect(t).toContain("1 focus block (1h 30m)");
    expect(t).toContain("1 fixed event");
    expect(t).toContain("Nothing is applied until you approve it.");
  });
  it("says so when applied automatically", () => {
    expect(planSummary(body({ autoApplied: true }), "auto")).toContain("applied it automatically");
  });
  it("says it was NOT applied when auto mode could not apply it", () => {
    const t = planSummary(body({ unscheduled: [{ taskId: "t2", title: "Big", remainingMin: 60 }] }), "auto");
    expect(t).toContain("1 task doesn't fully fit");
    expect(t).toContain("did not apply it automatically");
  });
  it("keeps the original text and the plan id in the card", () => {
    const c = makeCard(body(), "UTC", "my day");
    expect(c).toMatchObject({ type: "plan", planId: "p1", original: "my day", timezone: "UTC", messageKind: "proposed" });
  });
});
