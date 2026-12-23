import { Hono } from "hono";
import { z } from "zod";
import { requireUser } from "../auth";
import { decidePlanRow } from "../plan-decide";
import { logRun, ruleRun } from "../runs";
import { loadCurrentPlan } from "../current-plan";
import type { AppEnv } from "../types";

export const plans = new Hono<AppEnv>();
plans.use(requireUser);

/**
 * GET /api/plans/current
 * The newest proposed or approved plan for the day being planned, with its blocks, plus any
 * task that is not fully scheduled (so nothing is ever hidden from the user).
 */
plans.get("/current", async (c) => {
  const r = await loadCurrentPlan(c.get("db"), c.get("userId"));
  return c.json(r.json, r.http as 200);
});

async function decide(c: import("hono").Context<AppEnv>, status: "approved" | "rejected") {
  const id = c.req.param("id") ?? "";
  if (!z.uuid().safeParse(id).success) return c.json({ error: "invalid_id" }, 400);
  const r = await decidePlanRow(c.get("db"), c.get("userId"), id, status);
  if (r === "db_error") return c.json({ error: "db_error" }, 500);
  if (r === "not_found_or_not_proposed") return c.json({ error: "not_found_or_not_proposed" }, 404);
  // Same record as a decision made on the chat card, so it shows under "What I did".
  const reply = status === "approved" ? "Approved." : "Okay, I dropped that proposal.";
  await logRun(c.env, ruleRun(c.get("userId"), "command", { command: `plan_card_${status === "approved" ? "approve" : "reject"}` }, { reply }));
  return c.json({ ok: true, status });
}

plans.post("/:id/approve", (c) => decide(c, "approved"));
plans.post("/:id/reject", (c) => decide(c, "rejected"));
