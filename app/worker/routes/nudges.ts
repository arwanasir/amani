import { Hono } from "hono";
import { requireUser } from "../auth";
import type { AppEnv } from "../types";

/** The unread badge. A nudge is "unread" until the user opens the chat. */
export const nudges = new Hono<AppEnv>();
nudges.use(requireUser);

nudges.get("/unread", async (c) => {
  const { count, error } = await c
    .get("db")
    .from("messages")
    .select("id", { count: "exact", head: true })
    .eq("user_id", c.get("userId"))
    .not("nudge_key", "is", null)
    .is("read_at", null);
  if (error) return c.json({ error: "db_error" }, 500);
  return c.json({ count: count ?? 0 });
});

nudges.post("/read", async (c) => {
  const { error } = await c
    .get("db")
    .from("messages")
    .update({ read_at: new Date().toISOString() })
    .eq("user_id", c.get("userId"))
    .not("nudge_key", "is", null)
    .is("read_at", null);
  if (error) return c.json({ error: "db_error" }, 500);
  return c.json({ ok: true });
});
