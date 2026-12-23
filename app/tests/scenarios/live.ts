import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import type { Bindings } from "../../worker/types";
import cases from "./cases.json";
import { report, runCase } from "./runner";
import type { Case, CaseResult } from "./runner";

/**
 * `npm run scenarios`: the REAL model. Uses up to about 60 free model calls and writes
 * test-logs/scenarios-<time>.md. Only these runs count as test evidence.
 * One or a few cases: set SCENARIO_ONLY to their ids, for example "std-1,safe-1".
 */
it("runs the scripted conversations against the real model", async () => {
  const vars = Object.fromEntries(
    (existsSync(".dev.vars") ? readFileSync(".dev.vars", "utf8") : "")
      .split(/\r?\n/)
      .flatMap((l) => {
        const m = /^\s*([A-Z0-9_]+)\s*=\s*["']?([^"']*)["']?\s*$/.exec(l);
        return m ? [[m[1]!, m[2]!]] : [];
      }),
  );
  const env = { ...process.env, ...vars } as unknown as Bindings;
  expect(env.SUPABASE_SECRET_KEY, "app/.env needs the Supabase values").toBeTruthy();
  expect(vars.GEMINI_API_KEY ?? vars.GROQ_API_KEY, "app/.dev.vars needs a model key").toBeTruthy();
  env.GROQ_API_KEY ||= "none";

  const only = process.env.SCENARIO_ONLY?.split(",").map((s) => s.trim()).filter(Boolean);
  const chosen = (cases as Case[]).filter((c) => !only?.length || only.includes(c.id));
  const results: CaseResult[] = [];
  const stamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, "-");
  mkdirSync("test-logs", { recursive: true });
  for (const c of chosen) {
    results.push(await runCase(env, c, 4000)); // the pause keeps inside free per-minute limits
    writeFileSync(`test-logs/scenarios-${stamp}.md`, report(results, `${stamp} UTC`));
    console.log(`${results.at(-1)!.passed ? "pass" : "FAIL"} ${c.id} ${c.title}`);
  }
  console.log(`report: test-logs/scenarios-${stamp}.md (${results.filter((r) => r.passed).length}/${results.length} passed)`);
}, 900_000);
