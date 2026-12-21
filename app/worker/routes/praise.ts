import { Hono } from "hono";
import { requireUser } from "../auth";
import { DAILY_PRAISE_CAP, runPraiseForUser } from "../praise-service";
import type { AppEnv } from "../types";

export { DAILY_PRAISE_CAP };

export const praise = new Hono<AppEnv>();
praise.use(requireUser);

praise.post("/", async (c) => {
  const r = await runPraiseForUser({ env: c.env, db: c.get("db"), userId: c.get("userId") });
  return c.json(r.json, r.http as 200);
});
