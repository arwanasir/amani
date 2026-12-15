import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { commitments } from "../worker/routes/commitments";
import { plans } from "../worker/routes/plans";
import { localToUtc, planningDay } from "../worker/time";
import type { AppEnv, Bindings } from "../worker/types";
import { commitmentInput } from "../worker/schemas";

/**
 * Plans and commitments API against the REAL Supabase project (no model calls, no Groq quota).
 * Needs migration 0001 (schedule_blocks.title) applied. Creates two throwaway users, deletes them after.
 */
const e = process.env;
const configured = Boolean(e.SUPABASE_URL && e.SUPABASE_PUBLISHABLE_KEY && e.SUPABASE_SECRET_KEY);
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };

describe("commitment input validation", () => {
  const ok = { title: "Class", daysOfWeek: [1, 3], startTime: "09:00", endTime: "10:30" };
  it("accepts a valid commitment", () => expect(commitmentInput.safeParse(ok).success).toBe(true));
  it("rejects end before start, bad days and empty title", () => {
    expect(commitmentInput.safeParse({ ...ok, endTime: "08:00" }).success).toBe(false);
    expect(commitmentInput.safeParse({ ...ok, daysOfWeek: [] }).success).toBe(false);
    expect(commitmentInput.safeParse({ ...ok, daysOfWeek: [7] }).success).toBe(false);
    expect(commitmentInput.safeParse({ ...ok, daysOfWeek: [1, 1] }).success).toBe(false);
    expect(commitmentInput.safeParse({ ...ok, title: "  " }).success).toBe(false);
  });
});

describe.skipIf(!configured)("plans and commitments API (live database)", () => {
  const env = {
    SUPABASE_URL: e.SUPABASE_URL!,
    SUPABASE_PUBLISHABLE_KEY: e.SUPABASE_PUBLISHABLE_KEY!,
    SUPABASE_SECRET_KEY: e.SUPABASE_SECRET_KEY!,
    GROQ_API_KEY: "unused",
  } satisfies Bindings;
  const app = new Hono<AppEnv>().route("/api/plans", plans).route("/api/commitments", commitments);

  let admin: SupabaseClient;
  const created: string[] = [];
  let tokA = "";
  let tokB = "";
  let idA = "";
  let planId = "";
  let day = "";

  async function makeUser() {
    const email = `api-${crypto.randomUUID()}@example.test`;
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
    tokA = a.token;
    tokB = b.token;

    const tz = "Africa/Addis_Ababa";
    await admin.from("profiles").insert({ user_id: idA, role_type: "student", timezone: tz, work_start: "00:00", work_end: "23:59" });
    day = planningDay(tz, "23:59", Date.now());

    const di = await admin.from("day_inputs").insert({ user_id: idA, day, raw_text: "x" }).select("id").single();
    const t1 = await admin.from("tasks").insert({ user_id: idA, day_input_id: di.data!.id, title: "Partly done", estimate_min: 60 }).select("id").single();
    const t2 = await admin.from("tasks").insert({ user_id: idA, day_input_id: di.data!.id, title: "Did not fit", estimate_min: 45 }).select("id").single();
    const p = await admin.from("plans").insert({ user_id: idA, day, status: "proposed", flagged: true, explanation: "why" }).select("id").single();
    planId = p.data!.id;
    const at = (h: string) => new Date(localToUtc(day, h, tz)).toISOString();
    const ins = await admin.from("schedule_blocks").insert([
      { user_id: idA, plan_id: planId, task_id: t1.data!.id, kind: "task", title: "Partly done", starts_at: at("09:00"), ends_at: at("09:30") },
      { user_id: idA, plan_id: planId, task_id: null, kind: "commitment", title: "Gym", starts_at: at("18:00"), ends_at: at("19:00") },
    ]);
    expect(ins.error).toBeNull();
    void t2;
  });

  afterAll(async () => {
    for (const id of created) await admin?.auth.admin.deleteUser(id);
  });

  it("requires a token", async () => {
    const res = await app.request("/api/plans/current", {}, env);
    expect(res.status).toBe(401);
  });

  it("returns the current plan with block titles and the tasks that did not fully fit", async () => {
    const res = await call("GET", "/api/plans/current", tokA);
    expect(res.status).toBe(200);
    const j = (await res.json()) as any;
    expect(j.plan.id).toBe(planId);
    expect(j.plan.flagged).toBe(true);
    expect(j.blocks.map((b: any) => [b.kind, b.title])).toEqual([["task", "Partly done"], ["commitment", "Gym"]]);
    expect(j.unscheduled.map((u: any) => [u.title, u.remainingMin]).sort()).toEqual([["Did not fit", 45], ["Partly done", 30]].sort());
  });

  it("shows nothing to a different user", async () => {
    const res = await call("GET", "/api/plans/current", tokB);
    // user B has no profile: the API says so, and never returns A's plan
    expect([200, 400]).toContain(res.status);
    expect(JSON.stringify(await res.json())).not.toContain(planId);
  });

  it("another user cannot approve or reject my plan", async () => {
    expect((await call("POST", `/api/plans/${planId}/approve`, tokB)).status).toBe(404);
    expect((await call("POST", `/api/plans/${planId}/reject`, tokB)).status).toBe(404);
    const { data } = await admin.from("plans").select("status").eq("id", planId).single();
    expect(data!.status).toBe("proposed");
  });

  it("rejects a malformed id", async () => {
    expect((await call("POST", "/api/plans/not-a-uuid/approve", tokA)).status).toBe(400);
  });

  it("the owner can approve once; a decided plan cannot be decided again", async () => {
    const res = await call("POST", `/api/plans/${planId}/approve`, tokA);
    expect(res.status).toBe(200);
    const { data } = await admin.from("plans").select("status, approved_at").eq("id", planId).single();
    expect(data!.status).toBe("approved");
    expect(data!.approved_at).not.toBeNull();
    expect((await call("POST", `/api/plans/${planId}/approve`, tokA)).status).toBe(404);
    expect((await call("POST", `/api/plans/${planId}/reject`, tokA)).status).toBe(404);
  });

  it("commitments: validate, create, list, isolate, delete", async () => {
    const bad = await call("POST", "/api/commitments", tokA, { title: "x", daysOfWeek: [1], startTime: "10:00", endTime: "09:00" });
    expect(bad.status).toBe(400);

    const ok = await call("POST", "/api/commitments", tokA, { title: "Physics class", daysOfWeek: [1, 3], startTime: "09:00", endTime: "10:30" });
    expect(ok.status).toBe(201);
    const created = ((await ok.json()) as any).commitment;
    expect(created).toMatchObject({ title: "Physics class", daysOfWeek: [1, 3], startTime: "09:00", endTime: "10:30" });

    const list = (await (await call("GET", "/api/commitments", tokA)).json()) as any;
    expect(list.commitments).toHaveLength(1);
    const other = (await (await call("GET", "/api/commitments", tokB)).json()) as any;
    expect(other.commitments).toHaveLength(0);

    expect((await call("DELETE", `/api/commitments/${created.id}`, tokB)).status).toBe(404);
    expect((await call("DELETE", `/api/commitments/${created.id}`, tokA)).status).toBe(200);
    expect((await call("DELETE", `/api/commitments/${created.id}`, tokA)).status).toBe(404);
    expect((await call("DELETE", "/api/commitments/nope", tokA)).status).toBe(400);
  });
});
