import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prepareDay } from "../worker/day-service";
import { account } from "../worker/routes/account";
import { demo } from "../worker/routes/demo";
import type { AppEnv, Bindings } from "../worker/types";

/** Live database, throwaway users, no model. */
const e = process.env;
const configured = Boolean(e.SUPABASE_URL && e.SUPABASE_PUBLISHABLE_KEY && e.SUPABASE_SECRET_KEY);
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };

describe.skipIf(!configured)("demo account (live database)", () => {
  const env = {
    SUPABASE_URL: e.SUPABASE_URL!,
    SUPABASE_PUBLISHABLE_KEY: e.SUPABASE_PUBLISHABLE_KEY!,
    SUPABASE_SECRET_KEY: e.SUPABASE_SECRET_KEY!,
    GROQ_API_KEY: "unused",
  } satisfies Bindings;
  const app = new Hono<AppEnv>().route("/api/demo", demo).route("/api/account", account);
  let admin: SupabaseClient;
  const created: string[] = [];

  async function makeUser(isDemo: boolean) {
    const email = `demo-test-${crypto.randomUUID()}@example.test`;
    const password = crypto.randomUUID();
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, app_metadata: isDemo ? { demo: true } : {} });
    if (error || !data.user) throw new Error("createUser failed");
    created.push(data.user.id);
    const c = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, noSession);
    const s = await c.auth.signInWithPassword({ email, password });
    if (s.error || !s.data.session) throw new Error("signIn failed");
    return { id: data.user.id, token: s.data.session.access_token };
  }
  const call = (token: string, method: string, path: string, body: unknown) =>
    app.request(path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) }, env);
  const rows = async (table: string, id: string) => (await admin.from(table).select("*").eq("user_id", id)).data ?? [];
  const reset = { confirm: "RESET", tz: "Africa/Addis_Ababa" };

  beforeAll(() => {
    admin = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, noSession);
  });
  afterAll(async () => {
    for (const id of created) await admin?.auth.admin.deleteUser(id);
  });

  it("an ordinary user cannot reset, and nothing of theirs is touched", async () => {
    const u = await makeUser(false);
    await admin.from("reminders").insert({ user_id: u.id, text: "mine", remind_at: new Date().toISOString() });
    expect((await call(u.token, "POST", "/api/demo/reset", reset)).status).toBe(403);
    expect(await rows("reminders", u.id)).toHaveLength(1);
  });

  it("reset fills the demo account with the same sample data every time and keeps the run log", async () => {
    const u = await makeUser(true);
    for (let i = 0; i < 2; i++) expect((await call(u.token, "POST", "/api/demo/reset", reset)).status).toBe(200);
    expect(await rows("fixed_commitments", u.id)).toHaveLength(3);
    expect(await rows("focus_sessions", u.id)).toHaveLength(5);
    expect((await rows("tasks", u.id)).filter((t) => t.status === "done")).toHaveLength(5);
    expect((await rows("plans", u.id)).map((p) => p.status)).toEqual(["proposed"]);
    expect((await rows("schedule_blocks", u.id)).length).toBeGreaterThan(3);
    expect(await rows("messages", u.id)).toHaveLength(1);
    expect(await rows("facts", u.id)).toHaveLength(2);
    // The sample history is lighter than the sample plan, so judges see the reality check.
    expect((await rows("plans", u.id))[0]!.explanation).toContain("Reality check:");
    expect((await rows("profiles", u.id))[0]).toMatchObject({ display_name: "Demo" });
    expect(await rows("agent_runs", u.id)).toHaveLength(2); // one per reset, never cleared
  }, 60_000);

  it("the demo account may read 20 day plans a day, everyone else 6", async () => {
    const u = await makeUser(true);
    expect((await call(u.token, "POST", "/api/demo/reset", reset)).status).toBe(200);
    const db = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, { ...noSession, global: { headers: { authorization: `Bearer ${u.token}` } } });
    const used = async (n: number) =>
      admin.from("agent_runs").insert(Array.from({ length: n }, () => ({ user_id: u.id, kind: "intake", status: "ok", tool_calls: [], input_tokens: 0, output_tokens: 0, duration_ms: 1 })));
    const status = async (demoUser: boolean) => {
      const r = await prepareDay({ env, db, userId: u.id, demo: demoUser });
      return "fail" in r ? r.fail.status : 200;
    };
    expect((await used(6)).error).toBeNull();
    expect(await status(false)).toBe(429);
    expect(await status(true)).toBe(200);
    expect((await used(14)).error).toBeNull();
    expect(await status(true)).toBe(429);
  }, 60_000);

  it("the demo account cannot be deleted from the app", async () => {
    const u = await makeUser(true);
    expect((await call(u.token, "DELETE", "/api/account", { confirm: "DELETE" })).status).toBe(403);
    expect((await admin.auth.admin.getUserById(u.id)).data.user?.id).toBe(u.id);
  });
});
