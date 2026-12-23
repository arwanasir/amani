import { createClient } from "@supabase/supabase-js";
import { createMiddleware } from "hono/factory";
import type { AppEnv } from "./types";

/**
 * Requires `Authorization: Bearer <access token>`.
 * The token is verified (signature and expiry) with getClaims(); it is never
 * trusted just because it is present. On success the request gets:
 *  - userId: the verified user id
 *  - db: a Supabase client that acts as that user, so RLS is enforced by
 *    Postgres in addition to the explicit user_id filters in our routes.
 */
export const requireUser = createMiddleware<AppEnv>(async (c, next) => {
  const header = c.req.header("Authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) return c.json({ error: "missing_token" }, 401);

  const db = createClient(c.env.SUPABASE_URL, c.env.SUPABASE_PUBLISHABLE_KEY, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  const { data, error } = await db.auth.getClaims(token);
  const userId = data?.claims?.sub;
  if (error || !userId) return c.json({ error: "invalid_token" }, 401);

  c.set("userId", userId);
  // app_metadata can only be written with the server key or in the SQL editor, never by the user.
  c.set("demo", (data.claims.app_metadata as { demo?: unknown } | undefined)?.demo === true);
  c.set("db", db);
  await next();
});
