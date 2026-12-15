import { createClient } from "@supabase/supabase-js";
import type { Bindings } from "./types";

/**
 * Supabase pauses Free projects after about a week without database activity.
 * This runs on a daily Cron Trigger (see wrangler.jsonc) and makes one small
 * real query through the Data API, so the database sees traffic.
 * It reads a row COUNT only: no user data leaves the database.
 */
export async function keepAlive(
  env: Bindings,
): Promise<{ ok: boolean; error?: string }> {
  const db = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await db
    .from("profiles")
    .select("user_id", { count: "exact", head: true });

  if (error) {
    console.error("keepalive_failed", error.message);
    return { ok: false, error: error.message };
  }
  console.log("keepalive_ok");
  return { ok: true };
}
