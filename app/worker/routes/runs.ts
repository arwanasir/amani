import { Hono } from "hono";
import { requireUser } from "../auth";
import { actionLabel } from "../home";
import type { ActionRow } from "../home";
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

type Detail = { id: string; tool_calls: unknown; input: unknown; output: unknown };

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** What a logged row did, in short: the tools with their arguments, and the reply or the change. */
export function describeRun(kind: string, toolCalls: unknown, output: unknown): { tools: string[]; text: string | null } {
  const tools = (Array.isArray(toolCalls) ? toolCalls : []).flatMap((t) => {
    const c = t as { name?: unknown; arguments?: unknown };
    return typeof c?.name === "string" ? [cut(`${c.name} ${typeof c.arguments === "string" ? c.arguments : ""}`.trim(), 160)] : [];
  });
  const o = (output ?? {}) as Record<string, unknown>;
  const said = [o.shown, o.reply, o.text].find((v) => typeof v === "string" && v !== "") as string | undefined;
  const changes = kind === "settings" ? Object.entries(o).map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`).join(", ") : "";
  const text = changes || said || null;
  return { tools, text: text ? cut(text, 300) : null };
}

/**
 * GET /api/runs: the signed-in user's own agent runs (read-only table, RLS applies).
 * Returns the latest 50 with their tools and reply, plus totals over the latest 500.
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
  // The text is read for the 50 rows shown only, to keep the Worker's CPU time small.
  const shown = rows.slice(0, 50);
  const details = shown.length
    ? await c.get("db").from("agent_runs").select("id, tool_calls, input, output").in("id", shown.map((r) => r.id))
    : { data: [], error: null };
  if (details.error) return c.json({ error: "db_error" }, 500);
  const byId = new Map((details.data as Detail[]).map((d) => [d.id, d]));
  return c.json({
    summary: summarize(rows),
    latest: shown.map((r) => ({
      id: r.id,
      kind: r.kind,
      status: r.status,
      label: actionLabel({ ...r, input: byId.get(r.id)?.input, output: byId.get(r.id)?.output } as ActionRow),
      model: r.model,
      inputTokens: r.input_tokens ?? 0,
      outputTokens: r.output_tokens ?? 0,
      listCostUsd: num(r.list_cost_usd),
      durationMs: r.duration_ms ?? 0,
      createdAt: r.created_at,
      ...describeRun(r.kind, byId.get(r.id)?.tool_calls, byId.get(r.id)?.output),
    })),
  });
});
