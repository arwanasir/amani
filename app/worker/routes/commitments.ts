import { Hono } from "hono";
import { z } from "zod";
import { requireUser } from "../auth";
import { logRun, settingsRun } from "../runs";
import { commitmentInput } from "../schemas";
import type { AppEnv } from "../types";

const COLUMNS = "id, title, days_of_week, start_time, end_time";

type Row = { id: string; title: string; days_of_week: number[]; start_time: string; end_time: string };
const toApi = (r: Row) => ({
  id: r.id,
  title: r.title,
  daysOfWeek: r.days_of_week,
  startTime: String(r.start_time).slice(0, 5),
  endTime: String(r.end_time).slice(0, 5),
});

export const commitments = new Hono<AppEnv>();
commitments.use(requireUser);

commitments.get("/", async (c) => {
  const { data, error } = await c
    .get("db")
    .from("fixed_commitments")
    .select(COLUMNS)
    .eq("user_id", c.get("userId"))
    .order("start_time");
  if (error) return c.json({ error: "db_error" }, 500);
  return c.json({ commitments: (data as Row[]).map(toApi) });
});

commitments.post("/", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid_json" }, 400);
  }
  const parsed = commitmentInput.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "invalid_input", issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) },
      400,
    );
  }
  const p = parsed.data;
  const { data, error } = await c
    .get("db")
    .from("fixed_commitments")
    .insert({
      user_id: c.get("userId"),
      title: p.title,
      days_of_week: p.daysOfWeek,
      start_time: p.startTime,
      end_time: p.endTime,
    })
    .select(COLUMNS)
    .single();
  if (error || !data) return c.json({ error: "db_error" }, 500);
  await logRun(c.env, settingsRun(c.get("userId"), "commitments", { added: p.title, days: p.daysOfWeek, start: p.startTime, end: p.endTime }));
  return c.json({ commitment: toApi(data as Row) }, 201);
});

commitments.delete("/:id", async (c) => {
  const id = c.req.param("id");
  if (!z.uuid().safeParse(id).success) return c.json({ error: "invalid_id" }, 400);
  const { data, error } = await c
    .get("db")
    .from("fixed_commitments")
    .delete()
    .eq("id", id)
    .eq("user_id", c.get("userId"))
    .select("title");
  if (error) return c.json({ error: "db_error" }, 500);
  if (!data || data.length === 0) return c.json({ error: "not_found" }, 404);
  await logRun(c.env, settingsRun(c.get("userId"), "commitments", { removed: data[0]!.title }));
  return c.json({ ok: true });
});
