import { Hono } from "hono";
import { requireUser } from "../auth";
import { profileInput } from "../schemas";
import type { AppEnv } from "../types";

// Database columns are snake_case; the API speaks camelCase.
const COLUMNS =
  "display_name, role_type, timezone, work_start, work_end, peak_focus, tone, daily_focus_goal_min, autonomy, blocked_sites, max_nudges_per_day";

export const profile = new Hono<AppEnv>();
profile.use(requireUser);

profile.get("/", async (c) => {
  const { data, error } = await c
    .get("db")
    .from("profiles")
    .select(COLUMNS)
    .eq("user_id", c.get("userId"))
    .maybeSingle();

  if (error) return c.json({ error: "db_error" }, 500);
  if (!data) return c.json({ profile: null });

  return c.json({
    profile: {
      displayName: data.display_name ?? null,
      roleType: data.role_type,
      timezone: data.timezone,
      workStart: String(data.work_start).slice(0, 5),
      workEnd: String(data.work_end).slice(0, 5),
      peakFocus: data.peak_focus,
      tone: data.tone,
      dailyFocusGoalMin: data.daily_focus_goal_min,
      autonomy: data.autonomy,
      blockedSites: (data.blocked_sites as string[] | null) ?? [],
      maxNudgesPerDay: data.max_nudges_per_day ?? 4,
    },
  });
});

profile.put("/", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid_json" }, 400);
  }

  const parsed = profileInput.safeParse(body);
  if (!parsed.success) {
    return c.json(
      {
        error: "invalid_input",
        issues: parsed.error.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message,
        })),
      },
      400,
    );
  }
  const p = parsed.data;

  const { error } = await c.get("db").from("profiles").upsert(
    {
      user_id: c.get("userId"),
      // Only touch the name when the form sent one (chat onboarding sets it otherwise).
      ...(p.displayName ? { display_name: p.displayName } : {}),
      role_type: p.roleType,
      timezone: p.timezone,
      work_start: p.workStart,
      work_end: p.workEnd,
      peak_focus: p.peakFocus,
      tone: p.tone,
      daily_focus_goal_min: p.dailyFocusGoalMin,
      autonomy: p.autonomy,
      blocked_sites: p.blockedSites,
      ...(p.maxNudgesPerDay !== undefined ? { max_nudges_per_day: p.maxNudgesPerDay } : {}),
    },
    { onConflict: "user_id" },
  );

  if (error) return c.json({ error: "db_error" }, 500);
  return c.json({ ok: true });
});
