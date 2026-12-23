import { Hono } from "hono";
import { z } from "zod";
import { requireUser } from "../auth";
import { resetDemoData } from "../demo";
import type { AppEnv } from "../types";

const body = z.object({
  confirm: z.literal("RESET"),
  tz: z
    .string()
    .max(60)
    .refine((v) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone: v });
        return true;
      } catch {
        return false;
      }
    }),
});

export const demo = new Hono<AppEnv>();
demo.use(requireUser);

/** POST /api/demo/reset  { confirm: "RESET", tz }. Only for the demo account: it deletes that account's data. */
demo.post("/reset", async (c) => {
  if (!c.get("demo")) return c.json({ error: "not_demo_account" }, 403);
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return c.json({ error: "invalid_json" }, 400);
  }
  const parsed = body.safeParse(raw);
  if (!parsed.success) return c.json({ error: "invalid_input" }, 400);
  const ok = await resetDemoData(c.env, c.get("db"), c.get("userId"), parsed.data.tz);
  return ok ? c.json({ ok: true }) : c.json({ error: "reset_failed" }, 500);
});
