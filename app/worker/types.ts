import type { SupabaseClient } from "@supabase/supabase-js";

/** Values the Worker receives from wrangler.jsonc (vars) and Cloudflare secrets. */
export type Bindings = {
  SUPABASE_URL: string;
  /** Public key. Safe to expose. */
  SUPABASE_PUBLISHABLE_KEY: string;
  /** Server-only. Bypasses RLS. Never send to the browser or log it. */
  SUPABASE_SECRET_KEY: string;
  /** Server-only Groq key (Cloudflare secret). Never send to the browser or log it. */
  GROQ_API_KEY: string;
};

export type Variables = {
  userId: string;
  /** Client acting as the signed-in user, so Postgres RLS applies. */
  db: SupabaseClient;
};

export type AppEnv = { Bindings: Bindings; Variables: Variables };
