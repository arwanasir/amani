import { Hono } from "hono";
import { z } from "zod";
import { requireUser } from "../auth";
import { extractDay, handleNonTasks, prepareDay, savePlan } from "../day-service";
import type { AppEnv } from "../types";

export { DAILY_INTAKE_CAP } from "../day-service";

const body = z.object({ text: z.string().trim().min(1).max(2000) });

export const day = new Hono<AppEnv>();
day.use(requireUser);

/**
 * POST /api/day  { text }
 * Reads the user's plain-language day, extracts tasks (model), builds and validates a
 * schedule (deterministic code) and stores it as a PROPOSED plan. Nothing is applied
 * until the user approves it. The logic lives in day-service.ts (shared with the chat).
 */
day.post("/", async (c) => {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return c.json({ error: "invalid_json" }, 400);
  }
  const parsedBody = body.safeParse(raw);
  if (!parsedBody.success) return c.json({ error: "invalid_input" }, 400);
  const text = parsedBody.data.text;
  const d = { env: c.env, db: c.get("db"), userId: c.get("userId"), demo: c.get("demo") };

  const p = await prepareDay(d);
  if ("fail" in p) return c.json(p.fail.body, p.fail.status as 400);

  const ex = await extractDay(d, p.prep, text);
  const non = await handleNonTasks(d, ex);
  if (non) {
    if (non.kind === "failed") return c.json(non.fail.body, non.fail.status as 502);
    return c.json(non.body);
  }
  if (ex.outcome.kind !== "tasks") return c.json({ error: "server_error" }, 500);

  const saved = await savePlan(d, p.prep, ex, text, ex.outcome.tasks);
  if ("fail" in saved) return c.json(saved.fail.body, saved.fail.status as 500);
  const { autoApplied: _a, ...out } = saved.body;
  return c.json(out);
});
