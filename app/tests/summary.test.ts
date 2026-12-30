import { describe, expect, it } from "vitest";
import { greeting } from "../worker/chat";
import { MAX_SUMMARY_WORDS, buildSummary, openLoopLine, recapLine } from "../worker/summary";

const data = {
  tasks: [
    { title: "Write report", done: false },
    { title: "Read notes", done: true },
    { title: "Read notes", done: true }, // two blocks of one task
  ],
  sessionMin: [25, 25, 0],
};

describe("daily summary", () => {
  it("is built from what was logged", () => {
    expect(buildSummary("2026-12-29", data)).toEqual({
      day: "2026-12-29",
      summary: "Focused 50 min in 2 sessions. Finished: Read notes. Still open: Write report.",
      highlights: ["focused for 50 min", "finished Read notes"],
      openLoops: ["Write report"],
    });
  });

  it("writes nothing for an empty day", () => {
    expect(buildSummary("2026-12-29", { tasks: [], sessionMin: [] })).toBeNull();
  });

  it("stays within the word limit", () => {
    const tasks = Array.from({ length: 30 }, (_, i) => ({ title: `${"very long ".repeat(12)}${i}`, done: i % 2 === 0 }));
    expect(buildSummary("2026-12-29", { tasks, sessionMin: [] })!.summary.split(" ").length).toBeLessThanOrEqual(MAX_SUMMARY_WORDS);
  });
});

describe("morning opening", () => {
  const s = buildSummary("2026-12-29", data)!;

  it("names yesterday's open task inside the greeting", () => {
    const text = greeting({ tz: "Africa/Addis_Ababa", tone: "friendly", name: "Sara", now: Date.parse("2026-12-30T08:00:00+03:00") }, recapLine(s, "2026-12-30")).text;
    expect(text).toBe("Good morning, Sara! Yesterday you focused for 50 min and finished Read notes. Still open from yesterday: Write report. How are you feeling today?");
  });

  it("names the weekday for an older day", () => {
    expect(openLoopLine(s, "2027-01-02")).toBe("Still open from Tuesday: Write report.");
    expect(recapLine(s, "2027-01-02")).toContain("On Tuesday you focused");
  });
});
