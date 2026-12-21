import { Hono } from "hono";
import { requireUser } from "../auth";
import type { AppEnv } from "../types";

/** The unread badge. A nudge is "unread" until the user opens the chat. */
export const nudges = new Hono<AppEnv>();
nudges.use(requireUser);

nudges.get("/unread", async (c) => {
  // The newest few unread nudges come with the count, so the open app can hand them to the extension
  // for a desktop notification.
  const { data, count, error } = await c
    .get("db")
    .from("messages")
    .select("id, text", { count: "exact" })
    .eq("user_id", c.get("userId"))
    .not("nudge_key", "is", null)
    .is("read_at", null)
    .order("created_at", { ascending: false })
    .limit(3);
  if (error) return c.json({ error: "db_error" }, 500);
  return c.json({ count: count ?? 0, items: (data ?? []).map((m) => ({ id: m.id as string, text: m.text as string })) });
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
