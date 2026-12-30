import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

// Separate from vite.config.ts on purpose: tests must not load the Cloudflare plugin.
export default defineConfig(({ mode }) => ({
  test: {
    include: ["tests/**/*.test.ts"],
    // Makes SUPABASE_* from the git-ignored app/.env visible to the tests.
    env: loadEnv(mode, process.cwd(), ""),
    testTimeout: 60_000, // live-database tests take up to ~25 s each
    hookTimeout: 60_000,
  },
}));
