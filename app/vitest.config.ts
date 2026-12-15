import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

// Separate from vite.config.ts on purpose: tests must not load the Cloudflare plugin.
export default defineConfig(({ mode }) => ({
  test: {
    include: ["tests/**/*.test.ts"],
    // Makes SUPABASE_* from the git-ignored app/.env visible to the tests.
    env: loadEnv(mode, process.cwd(), ""),
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
}));
