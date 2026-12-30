import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { days } from "../worker/routes/days";
import { home } from "../worker/routes/home";
import { localDay } from "../worker/time";
import type { AppEnv, Bindings } from "../worker/types";

/**
 * The Today screen and past-days APIs against the REAL Supabase project. No model calls.
 * Creates two throwaway users and deletes them afterwards.
 */
const e = process.env;
const configured = Boolean(e.SUPABASE_URL && e.SUPABASE_PUBLISHABLE_KEY && e.SUPABASE_SECRET_KEY);
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };
const TZ = "UTC";
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

describe.skipIf(!configured)("home and past days (live database)", () => {
  const env = {
    SUPABASE_URL: e.SUPABASE_URL!,
    SUPABASE_PUBLISHABLE_KEY: e.SUPABASE_PUBLISHABLE_KEY!,
    SUPABASE_SECRET_KEY: e.SUPABASE_SECRET_KEY!,
    GROQ_API_KEY: "unused",
  } satisfies Bindings;
  const app = new Hono<AppEnv>().route("/api/home", home).route("/api/days", days);

  let admin: SupabaseClient;
  const created: string[] = [];
  let tokA = "";
  let tokB = "";
  const now = Date.now();
  const today = localDay(now, TZ);
  const yesterday = localDay(now - 24 * HOUR, TZ);

  async function makeUser() {
    const email = `ho-${crypto.randomUUID()}@example.test`;
    const password = crypto.randomUUID();
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user) throw new Error("createUser failed");
    created.push(data.user.id);
    const c = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, noSession);
    const s = await c.auth.signInWithPassword({ email, password });
    if (s.error || !s.data.session) throw new Error("signIn failed");
    return { id: data.user.id, token: s.data.session.access_token };
  }

  const get = async (path: string, token: string) => {
    const res = await app.request(path, { headers: { authorization: `Bearer ${token}` } }, env);
    return { status: res.status, body: (await res.json()) as any };
  };

  async function insert(table: string, row: Record<string, unknown>) {
    const { data, error } = await admin.from(table).insert(row).select("id").single();
    if (error) throw new Error(`${table}: ${error.message}`);
    return data!.id as string;
  }

  beforeAll(async () => {
    admin = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, noSession);
    const a = await makeUser();
    const b = await makeUser();
    tokA = a.token;
    tokB = b.token;
    // work_end 23:59 keeps "today" the planning day whatever time the test runs.
    const profile = { role_type: "student", timezone: TZ, work_start: "00:00", work_end: "23:59" };
    await admin.from("profiles").insert([{ user_id: a.id, ...profile }, { user_id: b.id, ...profile }]);

    const task = await insert("tasks", { user_id: a.id, title: "Essay", estimate_min: 60, status: "scheduled" });
    const block = (planId: string, start: number) =>
      insert("schedule_blocks", { user_id: a.id, plan_id: planId, task_id: task, kind: "task", title: "Essay", starts_at: iso(start), ends_at: iso(start + HOUR) });
    const approved = await insert("plans", { user_id: a.id, day: today, status: "approved", created_at: iso(now - 2 * HOUR) });
    await block(approved, now + HOUR);
    const proposed = await insert("plans", { user_id: a.id, day: today, status: "proposed" });
    await block(proposed, now + 2 * HOUR);
    const past = await insert("plans", { user_id: a.id, day: yesterday, status: "approved" });
    await block(past, now - 24 * HOUR);
    await insert("agent_runs", { user_id: a.id, kind: "replan", status: "ok", output: { planId: proposed } });
  });

  afterAll(async () => {
    for (const id of created) await admin?.auth.admin.deleteUser(id);
  });

  it("needs a signed-in user", async () => {
    expect((await app.request("/api/home", {}, env)).status).toBe(401);
    expect((await app.request("/api/days", {}, env)).status).toBe(401);
  });

  it("keeps the approved plan in force and lists what the proposal would change", async () => {
    const { status, body } = await get("/api/home", tokA);
    expect(status).toBe(200);
    expect(body.status).toBe("approved");
    expect(body.blocks).toHaveLength(1);
    expect(Date.parse(body.blocks[0].startsAt)).toBe(now + HOUR);
    expect(body.proposal.changes).toEqual([{ kind: "moved", title: "Essay", from: iso(now + HOUR), to: iso(now + 2 * HOUR) }]);
    expect(body.actions.map((x: any) => x.label)).toContain("Re-planned the rest of your day");
  });

  it("shows nothing of one user to another", async () => {
    const { body } = await get("/api/home", tokB);
    expect(body.blocks).toEqual([]);
    expect(body.actions).toEqual([]);
    expect((await get("/api/days", tokB)).body.days).toEqual([]);
    expect((await get(`/api/days/${yesterday}`, tokB)).body.blocks).toEqual([]);
  });

  it("lists past days and opens one", async () => {
    expect((await get("/api/days", tokA)).body.days).toEqual([expect.objectContaining({ day: yesterday, focusedMin: 0 })]);
    const one = await get(`/api/days/${yesterday}`, tokA);
    expect(one.body.blocks.map((b: any) => b.title)).toEqual(["Essay"]);
    expect((await get("/api/days/yesterday", tokA)).status).toBe(400);
  });
});
