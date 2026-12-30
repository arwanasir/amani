import { Hono } from "hono";
import { z } from "zod";
import { requireUser } from "../auth";
import { dayBounds } from "../focus-math";
import { logRun, settingsRun } from "../runs";
import { addDays } from "../summary";
import { localDay } from "../time";
import type { AppEnv } from "../types";

export const memory = new Hono<AppEnv>();
memory.use(requireUser);

const Body = z.object({ confirm: z.literal("FORGET") });

/**
 * DELETE /api/memory: "Forget everything". Erases saved facts, the chat and the daily summaries, and
 * remembers nothing from before tomorrow. The profile, plans, tasks, focus sessions and reminders
 * stay: the app runs on them. Safe to repeat if it stops half way.
 */
memory.delete("/", async (c) => {
  if (!Body.safeParse(await c.req.json().catch(() => null)).success) return c.json({ error: "confirm_required" }, 400);
  const db = c.get("db");
  const userId = c.get("userId");
  const prof = await db.from("profiles").select("timezone").eq("user_id", userId).maybeSingle();
  if (prof.error) return c.json({ error: "db_error" }, 500);
  if (!prof.data) return c.json({ error: "profile_required" }, 400);
  const tz = prof.data.timezone as string;
  const today = localDay(Date.now(), tz);
  const todayStart = new Date(dayBounds(today, tz).start).toISOString();

  // The cut-off first, so nothing below can be rebuilt from the logs.
  const steps = [
    () => db.from("profiles").update({ memory_from: addDays(today, 1) }).eq("user_id", userId),
    () => db.from("daily_summaries").update({ summary: "", highlights: [], open_loops: [], hidden: true }).eq("user_id", userId),
    () => db.from("facts").delete().eq("user_id", userId),
    () => db.from("messages").delete().eq("user_id", userId).is("nudge_key", null),
    // Today's check-ins stay: their keys are what stops them being sent a second time.
    () => db.from("messages").delete().eq("user_id", userId).lt("created_at", todayStart),
  ];
  for (const step of steps) if ((await step()).error) return c.json({ error: "db_error" }, 500);
  await logRun(c.env, settingsRun(userId, "memory", { forgot: "everything saved about you" }));
  return c.json({ ok: true });
});
