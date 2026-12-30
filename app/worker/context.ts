import type { Fact } from "./facts";
import type { DaySummary } from "./summary";

/**
 * What the chat model is given about the user, under a fixed budget. Tokens are ESTIMATED as
 * characters / 4 (no tokenizer in the Worker); the real count of each call is in agent_runs.
 * The budget covers this context only, not the fixed rules and the tool list.
 */

export const FACT_TOKENS = 400;
export const SUMMARY_TOKENS = 300;
export const TOTAL_TOKENS = 2200;
export const MAX_MESSAGES = 12;

export const estTokens = (s: string) => Math.ceil(s.length / 4);

/** Keeps lines in the order given until the next one would pass the budget. */
export function fitLines(lines: string[], budget: number): string[] {
  const out: string[] = [];
  let used = 0;
  for (const line of lines) {
    used += estTokens(`- ${line}\n`);
    if (used > budget) break;
    out.push(line);
  }
  return out;
}

/** Newest first, so what was said most recently survives when there are too many. */
export function factLines(facts: Fact[]): string[] {
  const newest = [...facts].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return fitLines(newest.map((f) => `(${f.category}) ${f.key}: ${f.value}`), FACT_TOKENS);
}

/** Given newest first. */
export function summaryLines(summaries: DaySummary[]): string[] {
  return fitLines(summaries.map((s) => `${s.day}: ${s.summary.replace(/[<>]/g, "")}`), SUMMARY_TOKENS);
}

/** The newest messages that fit in what is left, at most MAX_MESSAGES, still oldest first. */
export function fitHistory<T extends { text: string }>(history: T[], budget: number): T[] {
  const last = history.slice(-MAX_MESSAGES);
  let used = 0;
  let from = last.length;
  while (from > 0 && used + estTokens(last[from - 1]!.text) <= budget) used += estTokens(last[--from]!.text);
  return last.slice(from);
}
