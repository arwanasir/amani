import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NO_ACTIVITY_MESSAGE, checkMessage } from "../worker/praise";
import { DAILY_PRAISE_CAP, praise } from "../worker/routes/praise";
import { localDay } from "../worker/time";
import type { AppEnv, Bindings } from "../worker/types";

/**
 * Praise API against the REAL Supabase project. The Groq key is deliberately invalid, so the model
 * call is refused (401) and the template fallback is what we test. No Groq quota is used.
 */
const e = process.env;
const configured = Boolean(e.SUPABASE_URL && e.SUPABASE_PUBLISHABLE_KEY && e.SUPABASE_SECRET_KEY);
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };
const TZ = "Africa/Addis_Ababa";

describe.skipIf(!configured)("praise (live database, no real model)", () => {
  const env = {
    SUPABASE_URL: e.SUPABASE_URL!,
    SUPABASE_PUBLISHABLE_KEY: e.SUPABASE_PUBLISHABLE_KEY!,
    SUPABASE_SECRET_KEY: e.SUPABASE_SECRET_KEY!,
    GROQ_API_KEY: "invalid-key-for-tests",
  } satisfies Bindings;
  const app = new Hono<AppEnv>().route("/api/praise", praise);

  let admin: SupabaseClient;
  const created: string[] = [];
  let tokA = "";
  let tokB = "";
  let idA = "";

  async function makeUser() {
    const email = `pr-${crypto.randomUUID()}@example.test`;
    const password = crypto.randomUUID();
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user) throw new Error("createUser failed");
    created.push(data.user.id);
    const c = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, noSession);
    const s = await c.auth.signInWithPassword({ email, password });
    if (s.error || !s.data.session) throw new Error("signIn failed");
    return { id: data.user.id, token: s.data.session.access_token };
  }

  const ask = (token: string) =>
    app.request("/api/praise", { method: "POST", headers: { authorization: `Bearer ${token}` } }, env);

  beforeAll(async () => {
    admin = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, noSession);
    const a = await makeUser();
    const b = await makeUser();
    idA = a.id;
    tokA = a.token;
    tokB = b.token;
    await admin.from("profiles").insert([
      { user_id: a.id, role_type: "student", timezone: TZ, daily_focus_goal_min: 90, tone: "direct" },
      { user_id: b.id, role_type: "student", timezone: TZ, daily_focus_goal_min: 90, tone: "direct" },
    ]);
    // Only user A has activity today: one finished 30-minute session with 4 blocked attempts, one done task.
    const now = Date.now();
    await admin.from("focus_sessions").insert({
      user_id: a.id,
      planned_min: 30,
      started_at: new Date(now - 40 * 60_000).toISOString(),
      ended_at: new Date(now - 10 * 60_000).toISOString(),
      actual_min: 30,
      blocked_attempts: 4,
    });
    const di = await admin.from("day_inputs").insert({ user_id: a.id, day: localDay(now, TZ), raw_text: "x" }).select("id").single();
    await admin.from("tasks").insert({ user_id: a.id, day_input_id: di.data!.id, title: "Essay", estimate_min: 30, status: "done" });
  });

  afterAll(async () => {
    for (const id of created) await admin?.auth.admin.deleteUser(id);
  });

  it("requires a token", async () => {
    expect((await app.request("/api/praise", { method: "POST" }, env)).status).toBe(401);
  });

  it("no activity: fixed message, no model, and other users' data is never used", async () => {
    const res = await ask(tokB);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { message: string; source: string; facts: { focusedMin: number } };
    expect(body.message).toBe(NO_ACTIVITY_MESSAGE);
    expect(body.source).toBe("none");
    expect(body.facts.focusedMin).toBe(0);
  });

  it("activity with a refused model key: grounded template, and the run is logged", async () => {
    const res = await ask(tokA);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      message: string;
      source: string;
      facts: { focusedMin: number; sessions: number; tasksDone: number; tasksTotal: number; blockedAttempts: number; percentOfGoal: number };
    };
    expect(body.source).toBe("template");
    expect(body.facts).toMatchObject({ focusedMin: 30, sessions: 1, tasksDone: 1, tasksTotal: 1, blockedAttempts: 4, percentOfGoal: 33 });
    expect(checkMessage(body.message, body.facts as never).ok).toBe(true);
    expect(body.message).toContain("30 minutes");

    const runs = await admin.from("agent_runs").select("kind, status, model").eq("user_id", idA).eq("kind", "praise");
    expect(runs.data).toHaveLength(1);
    expect(runs.data![0]!.status).toBe("flagged");
  });

  it("refuses after the daily cap", async () => {
    for (let i = 1; i < DAILY_PRAISE_CAP; i++) expect((await ask(tokA)).status).toBe(200);
    const res = await ask(tokA);
    expect(res.status).toBe(429);
    expect(((await res.json()) as { error: string }).error).toBe("daily_limit");
  });
});
