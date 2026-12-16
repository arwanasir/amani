import { Hono } from "hono";
import { requireUser } from "../auth";
import type { AppEnv } from "../types";

export const runs = new Hono<AppEnv>();
runs.use(requireUser);

type Row = {
  id: string;
  kind: string;
  status: string;
  model: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  actual_cost_usd: string | number | null;
  list_cost_usd: string | number | null;
  duration_ms: number | null;
  created_at: string;
};

const num = (v: string | number | null) => (v === null ? 0 : Number(v));

/** Adds up runs per kind. Pure, so it is unit tested. */
export function summarize(rows: Pick<Row, "kind" | "input_tokens" | "output_tokens" | "actual_cost_usd" | "list_cost_usd">[]) {
  const byKind = new Map<string, { runs: number; tokens: number; actualCostUsd: number; listCostUsd: number }>();
  for (const r of rows) {
    const k = byKind.get(r.kind) ?? { runs: 0, tokens: 0, actualCostUsd: 0, listCostUsd: 0 };
    k.runs += 1;
    k.tokens += (r.input_tokens ?? 0) + (r.output_tokens ?? 0);
    k.actualCostUsd += num(r.actual_cost_usd);
    k.listCostUsd += num(r.list_cost_usd);
    byKind.set(r.kind, k);
  }
  const kinds = [...byKind.entries()].map(([kind, v]) => ({ kind, ...v }));
  const total = kinds.reduce(
    (a, k) => ({ runs: a.runs + k.runs, tokens: a.tokens + k.tokens, actualCostUsd: a.actualCostUsd + k.actualCostUsd, listCostUsd: a.listCostUsd + k.listCostUsd }),
    { runs: 0, tokens: 0, actualCostUsd: 0, listCostUsd: 0 },
  );
  return { kinds, total };
}

/**
 * GET /api/runs: the signed-in user's own agent runs (read-only table, RLS applies).
 * Returns the latest 50 without their input/output text, plus totals over the latest 500.
 */
runs.get("/", async (c) => {
  const { data, error } = await c
    .get("db")
    .from("agent_runs")
    .select("id, kind, status, model, input_tokens, output_tokens, actual_cost_usd, list_cost_usd, duration_ms, created_at")
    .eq("user_id", c.get("userId"))
    .order("created_at", { ascending: false })
    .limit(500);
  if (error) return c.json({ error: "db_error" }, 500);
  const rows = data as Row[];
  return c.json({
    summary: summarize(rows),
    latest: rows.slice(0, 50).map((r) => ({
      id: r.id,
      kind: r.kind,
      status: r.status,
      model: r.model,
      inputTokens: r.input_tokens ?? 0,
      outputTokens: r.output_tokens ?? 0,
      listCostUsd: num(r.list_cost_usd),
      durationMs: r.duration_ms ?? 0,
      createdAt: r.created_at,
    })),
  });
});
