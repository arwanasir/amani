import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { focus } from "../worker/routes/focus";
import { localDay } from "../worker/time";
import type { AppEnv, Bindings } from "../worker/types";

/**
 * Focus session API against the REAL Supabase project. No model calls, no Groq quota.
 * Creates two throwaway users and deletes them afterwards.
 */
const e = process.env;
const configured = Boolean(e.SUPABASE_URL && e.SUPABASE_PUBLISHABLE_KEY && e.SUPABASE_SECRET_KEY);
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };
const TZ = "Africa/Addis_Ababa";

describe.skipIf(!configured)("focus sessions (live database)", () => {
  const env = {
    SUPABASE_URL: e.SUPABASE_URL!,
    SUPABASE_PUBLISHABLE_KEY: e.SUPABASE_PUBLISHABLE_KEY!,
    SUPABASE_SECRET_KEY: e.SUPABASE_SECRET_KEY!,
    GROQ_API_KEY: "unused",
  } satisfies Bindings;
  const app = new Hono<AppEnv>().route("/api/focus", focus);

  let admin: SupabaseClient;
  const created: string[] = [];
  let tokA = "";
  let tokB = "";
  let idA = "";
  let idB = "";
  let taskA = "";
  let taskOfB = "";
  let sessionId = "";

  async function makeUser() {
    const email = `fo-${crypto.randomUUID()}@example.test`;
    const password = crypto.randomUUID();
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user) throw new Error("createUser failed");
    created.push(data.user.id);
    const c = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, noSession);
    const s = await c.auth.signInWithPassword({ email, password });
    if (s.error || !s.data.session) throw new Error("signIn failed");
    return { id: data.user.id, token: s.data.session.access_token };
  }

  const call = (method: string, path: string, token: string, body?: unknown) =>
    app.request(
      path,
      {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      env,
    );

  beforeAll(async () => {
    admin = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, noSession);
    const a = await makeUser();
    const b = await makeUser();
    idA = a.id;
    idB = b.id;
    tokA = a.token;
    tokB = b.token;
    await admin.from("profiles").insert([
      { user_id: idA, role_type: "student", timezone: TZ, daily_focus_goal_min: 90 },
      { user_id: idB, role_type: "student", timezone: TZ, daily_focus_goal_min: 60 },
    ]);
    const day = localDay(Date.now(), TZ);
    const dia = await admin.from("day_inputs").insert({ user_id: idA, day, raw_text: "x" }).select("id").single();
    const dib = await admin.from("day_inputs").insert({ user_id: idB, day, raw_text: "x" }).select("id").single();
    const ta = await admin.from("tasks").insert({ user_id: idA, day_input_id: dia.data!.id, title: "Essay", estimate_min: 60, status: "scheduled" }).select("id").single();
    const tb = await admin.from("tasks").insert({ user_id: idB, day_input_id: dib.data!.id, title: "Other", estimate_min: 30, status: "scheduled" }).select("id").single();
    taskA = ta.data!.id;
    taskOfB = tb.data!.id;
  });

  afterAll(async () => {
    for (const id of created) await admin?.auth.admin.deleteUser(id);
  });

  it("requires a token and a valid body", async () => {
    expect((await app.request("/api/focus/start", { method: "POST" }, env)).status).toBe(401);
    expect((await call("POST", "/api/focus/start", tokA, { plannedMin: 1 })).status).toBe(400);
    expect((await call("POST", "/api/focus/start", tokA, { plannedMin: 25, taskId: "nope" })).status).toBe(400);
  });

  it("rejects a negative or absurd blocked-attempts count", async () => {
    const id = crypto.randomUUID();
    expect((await call("POST", `/api/focus/${id}/end`, tokA, { blockedAttempts: -1 })).status).toBe(400);
    expect((await call("POST", `/api/focus/${id}/end`, tokA, { blockedAttempts: 10_000_000 })).status).toBe(400);
  });

  it("refuses a task that belongs to someone else", async () => {
    const res = await call("POST", "/api/focus/start", tokA, { plannedMin: 25, taskId: taskOfB });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toBe("unknown_task");
  });

  it("starts a session with server time, and a second start is refused", async () => {
    const res = await call("POST", "/api/focus/start", tokA, { plannedMin: 25, goal: "Write intro", taskId: taskA });
    expect(res.status).toBe(200);
    const s = ((await res.json()) as any).session;
    expect(s.goal).toBe("Write intro");
    expect(s.endedAt).toBeNull();
    expect(Math.abs(Date.now() - Date.parse(s.startedAt))).toBeLessThan(60_000);
    sessionId = s.id;

    const again = await call("POST", "/api/focus/start", tokA, { plannedMin: 25 });
    expect(again.status).toBe(409);
    expect(((await again.json()) as any).error).toBe("session_active");
  });

  it("another user cannot end my session", async () => {
    const res = await call("POST", `/api/focus/${sessionId}/end`, tokB, {});
    expect(res.status).toBe(404);
    const { data } = await admin.from("focus_sessions").select("ended_at").eq("id", sessionId).single();
    expect(data!.ended_at).toBeNull();
  });

  it("today shows the running session and no minutes yet", async () => {
    const r = await call("GET", "/api/focus/today", tokA);
    const j = (await r.json()) as any;
    expect(j, `status ${r.status}`).toHaveProperty("day");
    expect(j.active.id).toBe(sessionId);
    expect(j.focusedMin).toBe(0);
    expect(j.goalMin).toBe(90);
    expect(j.sessions).toEqual([]);
  });

  it("ending computes minutes on the server and marks the task done", async () => {
    // Move the start back 30 minutes so the elapsed time is known.
    const back = new Date(Date.now() - 30 * 60_000).toISOString();
    await admin.from("focus_sessions").update({ started_at: back }).eq("id", sessionId);

    const res = await call("POST", `/api/focus/${sessionId}/end`, tokA, { taskDone: true, actualMin: 999, blockedAttempts: 7 });
    expect(res.status).toBe(200);
    const s = ((await res.json()) as any).session;
    expect(s.actualMin).toBe(30);
    expect(s.blockedAttempts).toBe(7);
    expect(s.endedAt).not.toBeNull();

    const t = await admin.from("tasks").select("status").eq("id", taskA).single();
    expect(t.data!.status).toBe("done");
    const a1 = await admin.from("tasks").select("actual_min").eq("id", taskA).single();
    expect(a1.data!.actual_min).toBe(30); // remembered for estimate calibration

    const again = await call("POST", `/api/focus/${sessionId}/end`, tokA, {});
    expect(again.status).toBe(404);
  });

  it("today now totals the finished session", async () => {
    const r = await call("GET", "/api/focus/today", tokA);
    const j = (await r.json()) as any;
    expect(j, `status ${r.status}`).toHaveProperty("day");
    expect(j.active).toBeNull();
    expect(j.focusedMin).toBe(30);
    expect(j.sessions).toHaveLength(1);
  });

  it("a second session on the same task adds up in tasks.actual_min", async () => {
    const r = await call("POST", "/api/focus/start", tokA, { plannedMin: 15, taskId: taskA });
    const id = ((await r.json()) as any).session.id;
    await admin.from("focus_sessions").update({ started_at: new Date(Date.now() - 10 * 60_000).toISOString() }).eq("id", id);
    expect((await call("POST", `/api/focus/${id}/end`, tokA, {})).status).toBe(200);
    const a = await admin.from("tasks").select("actual_min").eq("id", taskA).single();
    expect(a.data!.actual_min).toBe(40);
  });

  it("a user with no profile gets a clear error", async () => {
    await admin.from("profiles").delete().eq("user_id", idB);
    expect((await call("GET", "/api/focus/today", tokB)).status).toBe(400);
  });
});
