import { Hono } from "hono";
import { requireUser } from "../auth";
import { checkinInput, runCheckin } from "../checkin-service";
import type { AppEnv } from "../types";

export const checkins = new Hono<AppEnv>();
checkins.use(requireUser);

/**
 * POST /api/checkins
 * Records how the day is going. Unless the user is simply on track, it builds a re-plan for the
 * rest of the day, with an explanation of what moved and why. The re-plan is only PROPOSED:
 * the current approved plan stays in force until the user approves it (or, with autonomy "auto",
 * when the re-plan is completely safe: nothing flagged and nothing left over).
 */
checkins.post("/", async (c) => {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return c.json({ error: "invalid_json" }, 400);
  }
  const parsed = checkinInput.safeParse(raw);
  if (!parsed.success) return c.json({ error: "invalid_input" }, 400);
  const r = await runCheckin({ env: c.env, db: c.get("db"), userId: c.get("userId") }, parsed.data);
  return c.json(r.json, r.http as 200);
});
