import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

/** `npm run scenarios`: the real-model conversations, kept out of the normal test run. */
export default defineConfig(({ mode }) => ({
  test: {
    include: ["tests/scenarios/live.ts"],
    env: loadEnv(mode, process.cwd(), ""),
    disableConsoleIntercept: true,
  },
}));
