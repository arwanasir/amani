import { Hono } from "hono";
import { z } from "zod";
import { requireUser } from "../auth";
import { forgetFact, listFacts, MAX_KEY } from "../facts";
import { logRun, settingsRun } from "../runs";
import type { AppEnv } from "../types";

const Body = z.object({ key: z.string().min(1).max(MAX_KEY) });

export const facts = new Hono<AppEnv>();
facts.use(requireUser);

facts.get("/", async (c) => {
  const list = await listFacts(c.get("db"), c.get("userId"));
  return list ? c.json({ facts: list }) : c.json({ error: "db_error" }, 500);
});

// The key travels in the body, so it does not end up in URL logs.
facts.delete("/", async (c) => {
  const parsed = Body.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid_input" }, 400);
  const removed = await forgetFact(c.get("db"), c.get("userId"), parsed.data.key);
  if (removed === null) return c.json({ error: "db_error" }, 500);
  if (removed === 0) return c.json({ error: "not_found" }, 404);
  await logRun(c.env, settingsRun(c.get("userId"), "memory", { forgot: parsed.data.key }));
  return c.json({ ok: true });
});
