import { describe, expect, it } from "vitest";
import { planSummary } from "../worker/chat-plan";
import { buildDayPlan } from "../worker/plan";
import { realityLine, typicalFocusMin } from "../worker/reality";

const end = Date.parse("2026-12-31T23:59:00Z");
const task = (title: string, min: number, priority = 2, deadline: number | null = null) => ({ title, min, priority, deadline });

describe("reality check", () => {
  it("needs three days of focus before it says anything", () => {
    expect(typicalFocusMin([60, 90, 0])).toBeNull();
    expect(typicalFocusMin([20, 40, 60, 75, 80])).toBe(60);
    expect(realityLine([task("A", 600)], null, end)).toBeNull();
  });

  it("is quiet when the plan is close to a usual day", () => {
    expect(realityLine([task("A", 70)], 60, end)).toBeNull();
  });

  it("states both numbers and suggests the least important task", () => {
    const line = realityLine([task("Report", 120, 1), task("Read", 45, 3), task("Slides", 60, 2)], 60, end)!;
    expect(line).toContain("this plan has 3h 45m of tasks");
    expect(line).toContain("you timed 1h in focus sessions");
    expect(line).toContain('leave "Read" (45m, no deadline given)');
  });

  it("never suggests leaving a task that is due soon", () => {
    const soon = end + 3_600_000;
    const line = realityLine([task("Due", 120, 3, soon), task("Later", 90, 1, end + 72 * 3_600_000)], 60, end)!;
    expect(line).toContain('"Later"');
    expect(line).not.toContain('"Due"');
    expect(realityLine([task("Due", 120, 3, soon), task("Due too", 90, 1, soon)], 60, end)).toContain("Everything here is due soon");
  });

  it("appears in the plan explanation and in the reply", () => {
    const now = Date.parse("2026-12-31T04:00:00Z");
    const built = buildDayPlan({
      profile: { timezone: "UTC", workStart: "08:00", workEnd: "20:00", peakFocus: "morning" },
      commitments: [],
      parsed: ["Report", "Slides"].map((title) => ({ title, estimate_min: 120, deadline_date: null, priority: 2 as const, start_time: null })),
      day: "2026-12-31",
      now,
      typicalFocusMin: 60,
    });
    expect(built.explanation).toContain("Reality check: this plan has 4h of tasks.");
    const reply = planSummary({ plan: { id: "p", day: "2026-12-31", status: "proposed", flagged: false, explanation: built.explanation }, blocks: [], unscheduled: [], autoApplied: false }, "ask_first");
    expect(reply).toContain("Reality check:");
  });
});
