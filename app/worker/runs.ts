import { createClient } from "@supabase/supabase-js";
import type { Bindings } from "./types";

export type RunRecord = {
  userId: string;
  kind: string;
  status: "ok" | "failed" | "flagged";
  input: unknown;
  toolCalls: unknown;
  output: unknown;
  error?: string | null;
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  /** null when the model has no known list price. */
  listCostUsd: number | null;
  durationMs: number;
};

/** A settings change or other rule-made change: no model, no tokens, no cost. */
export function settingsRun(userId: string, area: string, changed: Record<string, unknown>): RunRecord {
  return ruleRun(userId, "settings", { area }, changed);
}

type RuleKind = "settings" | "command" | "reminder" | "nudge" | "summary";

/** Something done by plain rules: no model, so no tokens and no cost. */
export function ruleRun(userId: string, kind: RuleKind, input: unknown, output: unknown, status: RunRecord["status"] = "ok"): RunRecord {
  return { userId, kind, status, input, toolCalls: [], output, model: null, inputTokens: 0, outputTokens: 0, listCostUsd: 0, durationMs: 0 };
}

/**
 * Writes one row to agent_runs. Users cannot write this table (read-only by design,
 * so they cannot edit the evidence); only the Worker can, with the secret key.
 * A logging failure must never break the user's request.
 */
export async function logRun(env: Bindings, r: RunRecord): Promise<void> {
  await logRuns(env, [r]);
}

/** Several rows in ONE insert, so a chat turn or a cron run costs a single subrequest for its log. */
export async function logRuns(env: Bindings, runs: RunRecord[]): Promise<void> {
  if (runs.length === 0) return;
  try {
    const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error } = await admin.from("agent_runs").insert(
      runs.map((r) => ({
        user_id: r.userId,
        kind: r.kind,
        status: r.status,
        input: r.input,
        tool_calls: r.toolCalls,
        output: r.output,
        error: r.error ?? null,
        model: r.model,
        input_tokens: r.inputTokens,
        output_tokens: r.outputTokens,
        actual_cost_usd: 0, // free plan
        list_cost_usd: r.listCostUsd,
        duration_ms: r.durationMs,
      })),
    );
    if (error) console.error("agent_run_log_failed", error.message);
  } catch (e) {
    console.error("agent_run_log_failed", e instanceof Error ? e.message : "unknown");
  }
}
