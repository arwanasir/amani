import { describe, expect, it } from "vitest";
import { FACT_TOKENS, MAX_MESSAGES, SUMMARY_TOKENS, estTokens, factLines, fitHistory, summaryLines } from "../worker/context";
import type { Fact } from "../worker/facts";

const fact = (i: number, value = "x".repeat(200)): Fact => ({ key: `fact ${i}`, value, category: "goal", updatedAt: `2026-12-${String(i).padStart(2, "0")}T00:00:00Z` });
const size = (lines: string[]) => lines.reduce((a, l) => a + estTokens(`- ${l}\n`), 0);

describe("context budget", () => {
  it("keeps the newest facts inside their budget, with the category", () => {
    const lines = factLines(Array.from({ length: 30 }, (_, i) => fact(i + 1)));
    expect(size(lines)).toBeLessThanOrEqual(FACT_TOKENS);
    expect(lines.length).toBeGreaterThan(3);
    expect(lines[0]).toContain("(goal) fact 30:");
  });

  it("keeps summaries inside their budget", () => {
    const s = { day: "2026-12-29", summary: "word ".repeat(120), highlights: [], openLoops: [] };
    expect(size(summaryLines([s, s, s]))).toBeLessThanOrEqual(SUMMARY_TOKENS);
  });

  it("drops the oldest messages first and never more than the maximum", () => {
    const history = Array.from({ length: 20 }, (_, i) => ({ text: `${i}`.padEnd(400, ".") }));
    expect(fitHistory(history, 10_000)).toEqual(history.slice(-MAX_MESSAGES));
    expect(fitHistory(history, 250)).toEqual(history.slice(-2));
    expect(fitHistory(history, -5)).toEqual([]);
  });
});
