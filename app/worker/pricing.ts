/**
 * LIST prices (what the same tokens would cost on a paid plan), in USD per 1M tokens.
 * We run on Groq's free plan, so the amount actually paid is 0; these numbers exist
 * so we can show cost per task honestly at normal paid prices.
 *
 * Source: third-party price trackers, read 14 Dec 2026 (Groq's own pricing page was
 * not readable by our tooling). ESTIMATE: verify on Groq's pricing page before
 * quoting these numbers in the pitch.
 */
export const PRICES_PER_MILLION_USD: Record<string, { input: number; output: number }> = {
  "qwen/qwen3.8-27b": { input: 0.8, output: 4.0 },
  "openai/gpt-oss-20b": { input: 0.075, output: 0.3 },
};

/** Returns null for an unknown model: we never invent a price. */
export function listCostUsd(model: string, inputTokens: number, outputTokens: number): number | null {
  const p = PRICES_PER_MILLION_USD[model];
  if (!p) return null;
  return (inputTokens * p.input + outputTokens * p.output) / 1_000_000;
}
