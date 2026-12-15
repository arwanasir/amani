import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkins } from "../worker/routes/checkins";
import { plans } from "../worker/routes/plans";
import { localDay, planningDay } from "../worker/time";
import type { AppEnv, Bindings } from "../worker/types";

/**
 * Check-in and re-plan API against the REAL Supabase project. Deterministic: no model calls, no Groq quota.
 * Needs migration 0001 applied. Creates two throwaway users and deletes them afterwards.
 */
const e = process.env;
const configured = Boolean(e.SUPABASE_URL && e.SUPABASE_PUBLISHABLE_KEY && e.SUPABASE_SECRET_KEY);
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };
const TZ = "Africa/Addis_Ababa";

describe.skipIf(!configured)("check-ins and re-planning (live database)", () => {
  const env = {
    SUPABASE_URL: e.SUPABASE_URL!,
    SUPABASE_PUBLISHABLE_KEY: e.SUPABASE_PUBLISHABLE_KEY!,
    SUPABASE_SECRET_KEY: e.SUPABASE_SECRET_KEY!,
    GROQ_API_KEY: "unused",
  } satisfies Bindings;
  const app = new Hono<AppEnv>().route("/api/checkins", checkins).route("/api/plans", plans);

  let admin: SupabaseClient;
  const created: string[] = [];
  let tokA = "";
  let tokB = "";
  let idA = "";
  let planId = "";
  let taskA = "";
  let taskB = "";
  let replanId = "";

  async function makeUser() {
    const email = `ci-${crypto.randomUUID()}@example.test`;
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
  const status = async (id: string) =>
    (await admin.from("plans").select("status").eq("id", id).single()).data!.status as string;

  beforeAll(async () => {
    admin = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, noSession);
    const a = await makeUser();
    const b = await makeUser();
    idA = a.id;
    tokA = a.token;
    tokB = b.token;

    // Working hours cover the whole local day, so the test works at any time of day.
    await admin.from("profiles").insert({
      user_id: idA, role_type: "student", timezone: TZ, work_start: "00:00", work_end: "23:59", autonomy: "ask_first",
    });
    const now = Date.now();
    const day = localDay(now, TZ);
    const di = await admin.from("day_inputs").insert({ user_id: idA, day, raw_text: "x" }).select("id").single();
    const ta = await admin.from("tasks").insert({ user_id: idA, day_input_id: di.data!.id, title: "Task A", estimate_min: 60, status: "scheduled" }).select("id").single();
    const tb = await admin.from("tasks").insert({ user_id: idA, day_input_id: di.data!.id, title: "Task B", estimate_min: 30, status: "scheduled" }).select("id").single();
    taskA = ta.data!.id;
    taskB = tb.data!.id;
    const p = await admin.from("plans").insert({ user_id: idA, day, status: "approved", approved_at: new Date().toISOString() }).select("id").single();
    planId = p.data!.id;
    const iso = (ms: number) => new Date(ms).toISOString();
    const ins = await admin.from("schedule_blocks").insert([
      { user_id: idA, plan_id: planId, task_id: taskA, kind: "task", title: "Task A", starts_at: iso(now - 40 * 60000), ends_at: iso(now - 10 * 60000) },
      { user_id: idA, plan_id: planId, task_id: taskB, kind: "task", title: "Task B", starts_at: iso(now + 20 * 60000), ends_at: iso(now + 50 * 60000) },
    ]);
    expect(ins.error).toBeNull();
  });

  afterAll(async () => {
    for (const id of created) await admin?.auth.admin.deleteUser(id);
  });

  it("requires a token and a valid body", async () => {
    expect((await app.request("/api/checkins", { method: "POST" }, env)).status).toBe(401);
    expect((await call("POST", "/api/checkins", tokA, { status: "great" })).status).toBe(400);
    expect((await call("POST", "/api/checkins", tokA, { status: "behind", doneTaskIds: [crypto.randomUUID()] })).status).toBe(400);
  });

  it("a user with no profile or approved plan gets a clear error and cannot touch someone else's plan", async () => {
    const res = await call("POST", "/api/checkins", tokB, { status: "behind" });
    expect([400, 404]).toContain(res.status);
    expect(await status(planId)).toBe("approved");
  });

  it("on track with nothing ticked only records the check-in", async () => {
    const res = await call("POST", "/api/checkins", tokA, { status: "on_track" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).replan).toBeNull();
    const { data } = await admin.from("check_ins").select("status").eq("user_id", idA);
    expect(data!.map((r) => r.status)).toEqual(["on_track"]);
    expect(await status(planId)).toBe("approved");
  });

  it("behind with a task ticked as done proposes a re-plan and leaves the approved plan in force", async () => {
    const res = await call("POST", "/api/checkins", tokA, { status: "behind", doneTaskIds: [taskA] });
    expect(res.status).toBe(200);
    const j = (await res.json()) as any;
    expect(j.replan.status).toBe("proposed");
    expect(j.replan.autoApplied).toBe(false);
    expect(j.replan.explanation).toContain("re-planned");
    expect(j.replan.explanation).toContain('Done: "Task A"');
    replanId = j.replan.planId;

    expect(await status(planId)).toBe("approved");
    expect(await status(replanId)).toBe("proposed");
    const t = await admin.from("tasks").select("status").eq("id", taskA).single();
    expect(t.data!.status).toBe("done");

    const cur = (await (await call("GET", "/api/plans/current", tokA)).json()) as any;
    expect(cur.plan.id).toBe(replanId);
    expect(cur.hasApproved).toBe(true);
    expect(cur.unscheduled.map((u: any) => u.title)).not.toContain("Task A");
  });

  it("the re-plan keeps the past and has a task B block in the future", async () => {
    const { data } = await admin.from("schedule_blocks").select("task_id, starts_at").eq("plan_id", replanId);
    expect(data!.some((b) => b.task_id === taskA)).toBe(true); // history kept
    const future = data!.filter((b) => b.task_id === taskB && Date.parse(b.starts_at) > Date.now() - 60_000);
    expect(future.length).toBeGreaterThan(0);
  });

  it("rejecting the re-plan keeps the original approved plan current", async () => {
    // Use a second proposal so the main one stays available for the approve test.
    const second = await call("POST", "/api/checkins", tokA, { status: "behind" });
    const secondId = ((await second.json()) as any).replan.planId as string;
    expect(await status(replanId)).toBe("superseded"); // older proposal retired
    expect((await call("POST", `/api/plans/${secondId}/reject`, tokA)).status).toBe(200);
    const cur = (await (await call("GET", "/api/plans/current", tokA)).json()) as any;
    expect(cur.plan.id).toBe(planId);
    expect(cur.plan.status).toBe("approved");
    replanId = ""; // a fresh proposal is needed below
  });

  it("approving a re-plan replaces the old approved plan", async () => {
    const r = await call("POST", "/api/checkins", tokA, { status: "behind" });
    replanId = ((await r.json()) as any).replan.planId;
    expect((await call("POST", `/api/plans/${replanId}/approve`, tokA)).status).toBe(200);
    expect(await status(replanId)).toBe("approved");
    expect(await status(planId)).toBe("superseded");
  });

  it("with autonomy auto, a completely safe re-plan is applied without asking", async () => {
    await admin.from("profiles").update({ autonomy: "auto" }).eq("user_id", idA);
    const r = await call("POST", "/api/checkins", tokA, { status: "done_early", doneTaskIds: [taskB] });
    const j = (await r.json()) as any;
    expect(j.replan.autoApplied).toBe(true);
    expect(j.replan.status).toBe("approved");
    expect(await status(j.replan.planId)).toBe("approved");
    expect(await status(replanId)).toBe("superseded");
  });

  it("says so when the approved plan is for tomorrow (planned after working hours)", async () => {
    const late = await makeUser();
    // Working hours ended at 00:01, so "now" is always after them and the planning day is tomorrow.
    await admin.from("profiles").insert({ user_id: late.id, role_type: "student", timezone: TZ, work_start: "00:00", work_end: "00:01" });
    const tomorrow = planningDay(TZ, "00:01", Date.now());
    expect(tomorrow > localDay(Date.now(), TZ)).toBe(true);
    await admin.from("plans").insert({ user_id: late.id, day: tomorrow, status: "approved" });
    const res = await call("POST", "/api/checkins", late.token, { status: "behind" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as any).error).toBe("day_not_started");
  });

  it("logs every re-plan with zero tokens (it uses no model)", async () => {
    const { data } = await admin.from("agent_runs").select("kind, input_tokens, list_cost_usd, model").eq("user_id", idA).eq("kind", "replan");
    expect(data!.length).toBeGreaterThanOrEqual(4);
    for (const r of data!) {
      expect(r.input_tokens).toBe(0);
      expect(Number(r.list_cost_usd)).toBe(0);
      expect(r.model).toBeNull();
    }
  });
});
