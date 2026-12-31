import { Hono } from "hono";
import { requireUser } from "../auth";
import { logRun, settingsRun } from "../runs";
import { profileInput, timezoneInput } from "../schemas";
import type { AppEnv } from "../types";

// Database columns are snake_case; the API speaks camelCase.
const COLUMNS =
  "display_name, role_type, timezone, work_start, work_end, peak_focus, tone, daily_focus_goal_min, autonomy, blocked_sites, max_nudges_per_day, water_every_min";

/** The database returns times as "09:00:00"; the form sends "09:00". */
const comparable = (v: unknown) => (typeof v === "string" && /^\d\d:\d\d:\d\d/.test(v) ? v.slice(0, 5) : JSON.stringify(v ?? null));
const changedFields = (before: Record<string, unknown> | null, after: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(after).filter(([k, v]) => !before || comparable(before[k]) !== comparable(typeof v === "string" && /^\d\d:\d\d$/.test(v) ? `${v}:00` : v)),
  );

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
      waterEveryMin: data.water_every_min ?? 0,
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

  // Read first, so the log holds only what really changed.
  const { data: before } = await c.get("db").from("profiles").select(COLUMNS).eq("user_id", c.get("userId")).maybeSingle();

  const row = {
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
      ...(p.waterEveryMin !== undefined ? { water_every_min: p.waterEveryMin } : {}),
  };
  const { error } = await c.get("db").from("profiles").upsert({ user_id: c.get("userId"), ...row }, { onConflict: "user_id" });

  if (error) return c.json({ error: "db_error" }, 500);
  const changed = changedFields(before as Record<string, unknown> | null, row);
  if (Object.keys(changed).length > 0) await logRun(c.env, settingsRun(c.get("userId"), "profile", changed));
  return c.json({ ok: true });
});

/** Changes the time zone alone, so a half-filled profile can still fix its clock. */
profile.put("/timezone", async (c) => {
  const parsed = timezoneInput.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid_input" }, 400);

  const { data, error } = await c.get("db").from("profiles").update(parsed.data).eq("user_id", c.get("userId")).select("user_id");
  if (error) return c.json({ error: "db_error" }, 500);
  if (data.length === 0) return c.json({ error: "no_profile" }, 404);
  await logRun(c.env, settingsRun(c.get("userId"), "profile", parsed.data));
  return c.json({ ok: true });
});
