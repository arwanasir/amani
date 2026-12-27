import { createClient } from "@supabase/supabase-js";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../types";

/** Public: anyone may add a sign-up, nobody can read them through the app. */
export const WAITLIST_CAP = 2000;

export const waitlistInput = z.object({
  price: z.enum(["free", "2", "5", "10"]),
  email: z.string().trim().toLowerCase().max(200).pipe(z.email()).optional(),
  adult: z.literal(true),
  // Hidden field people never see. Only bots fill it in.
  website: z.string().max(200).optional(),
});

export const waitlist = new Hono<AppEnv>();

waitlist.post("/", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid_json" }, 400);
  }
  const parsed = waitlistInput.safeParse(body);
  if (!parsed.success) return c.json({ error: "invalid_input" }, 400);
  const { price, email, website } = parsed.data;
  if (website) return c.json({ ok: true }); // a bot: say nothing, store nothing

  const db = createClient(c.env.SUPABASE_URL, c.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const { count, error: ce } = await db.from("waitlist").select("id", { count: "exact", head: true });
  if (ce) return c.json({ error: "db_error" }, 500);
  if ((count ?? 0) >= WAITLIST_CAP) return c.json({ error: "list_full" }, 503);

  // The same email counts once; the answer is the same either way, so it does not reveal who signed up.
  const { error } = await db.from("waitlist").upsert({ price, email: email ?? null }, { onConflict: "email", ignoreDuplicates: true });
  if (error) return c.json({ error: "db_error" }, 500);
  return c.json({ ok: true });
});
