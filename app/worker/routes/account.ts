import { createClient } from "@supabase/supabase-js";
import { Hono } from "hono";
import { z } from "zod";
import { requireUser } from "../auth";
import type { AppEnv } from "../types";

const body = z.object({ confirm: z.literal("DELETE") });

export const account = new Hono<AppEnv>();
account.use(requireUser);

/**
 * DELETE /api/account  { confirm: "DELETE" }
 * Deletes the signed-in user. Every table references auth.users with ON DELETE CASCADE, so the
 * profile, tasks, plans, check-ins, focus sessions and the run log all go with it. Irreversible.
 */
account.delete("/", async (c) => {
  // Judges share the demo login: one of them must not be able to remove it for the others.
  if (c.get("demo")) return c.json({ error: "demo_account", message: "The demo account cannot be deleted." }, 403);
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return c.json({ error: "invalid_json" }, 400);
  }
  if (!body.safeParse(raw).success) return c.json({ error: "confirmation_required" }, 400);

  const admin = createClient(c.env.SUPABASE_URL, c.env.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  // Only ever the verified caller's own id (from the checked token), never one from the request.
  const { error } = await admin.auth.admin.deleteUser(c.get("userId"));
  if (error) {
    console.error("account_delete_failed", error.message);
    return c.json({ error: "delete_failed" }, 500);
  }
  return c.json({ ok: true });
});
