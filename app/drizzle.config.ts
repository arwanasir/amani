import { defineConfig } from "drizzle-kit";

// DATABASE_URL is only needed for `drizzle-kit migrate`/`push`, not `generate`.
// Keep it in a local .env file (never commit it).
export default defineConfig({
  dialect: "postgresql",
  schema: "./db/schema.ts",
  out: "./db/migrations",
  // Make drizzle-kit aware of Supabase's built-in roles so it does not try to
  // create them.
  entities: { roles: { provider: "supabase" } },
  dbCredentials: { url: process.env.DATABASE_URL ?? "" },
});
