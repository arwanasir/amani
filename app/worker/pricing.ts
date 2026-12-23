/**
 * LIST prices (what the same tokens would cost on a paid plan), in USD per 1M tokens.
 * We run on Groq's free plan, so the amount actually paid is 0; these numbers exist
 * so we can show cost per task honestly at normal paid prices.
 *
 * Source: third-party price trackers, read 14 Dec 2026 (Groq's own pricing page was
 * not readable by our tooling). ESTIMATE: verify on Groq's pricing page before
 * quoting these numbers in the pitch.
 *
 * Gemini: Google's pricing page, read 22 Dec 2026. 3.6 Flash costs more from 1 Jan 2027.
 */
export const PRICES_PER_MILLION_USD: Record<string, { input: number; output: number }> = {
  "qwen/qwen3.8-27b": { input: 0.8, output: 4.0 },
  "openai/gpt-oss-20b": { input: 0.075, output: 0.3 },
  "gemini-3.6-flash": { input: 0.75, output: 3.75 },
  "gemini-3.5-flash-lite": { input: 0.3, output: 2.5 },
};

/** Price changes with a known start date. */
const NEW_PRICES: Record<string, { from: number; input: number; output: number }> = {
  "gemini-3.6-flash": { from: Date.UTC(2027, 0, 1), input: 1.5, output: 7.5 },
};

/** Returns null for an unknown model: we never invent a price. */
export function listCostUsd(model: string, inputTokens: number, outputTokens: number, at: number = Date.now()): number | null {
  const next = NEW_PRICES[model];
  const p = next && at >= next.from ? next : PRICES_PER_MILLION_USD[model];
  if (!p) return null;
  return (inputTokens * p.input + outputTokens * p.output) / 1_000_000;
}
