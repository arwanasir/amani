import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runNudges } from "../worker/nudge-run";
import { chat, testHooks } from "../worker/routes/chat";
import { nudges } from "../worker/routes/nudges";
import type { AppEnv, Bindings } from "../worker/types";
import { localDay } from "../worker/time";

/** Live database + throwaway users. Needs migration 0005. runNudges is limited to the test users. */
const e = process.env;
const configured = Boolean(e.SUPABASE_URL && e.SUPABASE_PUBLISHABLE_KEY && e.SUPABASE_SECRET_KEY);
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };

/** 10:00 UTC today: outside the midday and end-of-day checks, so the result does not depend on when the tests run. */
const quietNow = () => new Date().setUTCHours(10, 0, 0, 0);

describe.skipIf(!configured)("reminders and nudges (live database)", () => {
  const env = {
    SUPABASE_URL: e.SUPABASE_URL!,
    SUPABASE_PUBLISHABLE_KEY: e.SUPABASE_PUBLISHABLE_KEY!,
    SUPABASE_SECRET_KEY: e.SUPABASE_SECRET_KEY!,
    GROQ_API_KEY: "unused",
  } satisfies Bindings;
  const app = new Hono<AppEnv>().route("/api/chat", chat).route("/api/nudges", nudges);
  let admin: SupabaseClient;
  let ready = false;
  const created: string[] = [];
  let modelCalls = 0;

  async function makeUser(profile: Record<string, unknown> = {}) {
    const email = `nz-${crypto.randomUUID()}@example.test`;
    const password = crypto.randomUUID();
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user) throw new Error("createUser failed");
    created.push(data.user.id);
    await admin.from("profiles").insert({
      user_id: data.user.id, display_name: "Sara", role_type: "student", timezone: "UTC",
      work_start: "00:00", work_end: "23:59", peak_focus: "morning", tone: "friendly",
      daily_focus_goal_min: 120, autonomy: "ask_first", blocked_sites: [], ...profile,
    });
    const c = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, noSession);
    const s = await c.auth.signInWithPassword({ email, password });
    if (s.error || !s.data.session) throw new Error("signIn failed");
    return { id: data.user.id, token: s.data.session.access_token };
  }
  const call = (token: string, path: string, body?: unknown) =>
    app.request(path, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }, env);
  const say = async (token: string, text: string) => {
    const res = await call(token, "/api/chat", { text });
    expect(res.status).toBe(200);
    return ((await res.json()) as { messages: { text: string }[] }).messages;
  };
  const unread = async (token: string) => ((await (await call(token, "/api/nudges/unread")).json()) as { count: number }).count;
  const nudgeRows = async (id: string) =>
    ((await admin.from("messages").select("nudge_key, text, read_at").eq("user_id", id).not("nudge_key", "is", null)).data ?? []) as { nudge_key: string; text: string; read_at: string | null }[];

  beforeAll(async () => {
    admin = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, noSession);
    ready = !(await admin.from("reminders").select("id").limit(1)).error && !(await admin.from("messages").select("nudge_key").limit(1)).error;
  });
  beforeEach(() => {
    modelCalls = 0;
    testHooks.call = (async () => {
      modelCalls += 1;
      throw new Error("the model must not be used for reminders");
    }) as never;
  });
  afterAll(async () => {
    testHooks.call = undefined;
    for (const id of created) await admin?.auth.admin.deleteUser(id);
  });

  it("a reminder is set from chat with no model call, delivered once, and badge + read work", async (ctx) => {
    if (!ready) ctx.skip();
    // No proactive nudges: only the reminder matters here (reminders ignore that limit).
    const u = await makeUser({ max_nudges_per_day: 0 });
    await call(u.token, "/api/chat");
    await say(u.token, "Okay"); // how are you -> ask_today
    const r = await say(u.token, "remind me to call mom in 20 minutes");
    expect(r.at(-1)!.text).toContain("Done. I'll remind you");
    expect(r.at(-1)!.text).toContain("call mom");
    expect(modelCalls).toBe(0);
    const pending = (await admin.from("reminders").select("text, status").eq("user_id", u.id)).data!;
    expect(pending).toEqual([{ text: "call mom", status: "pending" }]);

    // Not due yet: nothing is delivered.
    expect(await runNudges(env, Date.now(), [u.id])).toMatchObject({ reminders: 0 });
    // 21 minutes later: delivered once, even if the cron runs again.
    const later = Date.now() + 21 * 60_000;
    expect((await runNudges(env, later, [u.id])).reminders).toBe(1);
    expect((await runNudges(env, later, [u.id])).reminders).toBe(0);
    const rows = await nudgeRows(u.id);
    expect(rows.filter((x) => x.nudge_key.startsWith("reminder:"))).toHaveLength(1);
    expect(rows[0]!.text).toBe("Reminder: call mom");
    expect((await admin.from("reminders").select("status").eq("user_id", u.id)).data![0]!.status).toBe("sent");

    expect(await unread(u.token)).toBe(1);
    expect((await call(u.token, "/api/nudges/read", {})).status).toBe(200);
    expect(await unread(u.token)).toBe(0);

    // The nudge did not disturb the conversation: the chat still takes the next message normally.
    const again = await say(u.token, "remind me to stretch in 5 minutes");
    expect(again.at(-1)!.text).toContain("Done.");
  });

  it("does not guess an ambiguous time, and asks when there is none", async (ctx) => {
    if (!ready) ctx.skip();
    const u = await makeUser();
    await call(u.token, "/api/chat");
    await say(u.token, "Okay");
    expect((await say(u.token, "remind me to call mom at 5")).at(-1)!.text).toContain("morning or the evening");
    expect((await say(u.token, "remind me to call mom")).at(-1)!.text).toContain("When should I remind you");
    expect(((await admin.from("reminders").select("id").eq("user_id", u.id)).data ?? []).length).toBe(0);
    expect(modelCalls).toBe(0);
  });

  it("nudges before a focus block, once, and not when nudges are off", async (ctx) => {
    if (!ready) ctx.skip();
    const on = await makeUser();
    const off = await makeUser({ max_nudges_per_day: 0 });
    const now = quietNow();
    for (const u of [on, off]) {
      const { data: plan } = await admin.from("plans").insert({ user_id: u.id, day: localDay(now, "UTC"), status: "approved" }).select("id").single();
      const { data: task } = await admin.from("tasks").insert({ user_id: u.id, title: "Physics report", estimate_min: 60 }).select("id").single();
      await admin.from("schedule_blocks").insert({
        user_id: u.id, plan_id: plan!.id, task_id: task!.id, kind: "task", title: "Physics report",
        starts_at: new Date(now + 5 * 60_000).toISOString(), ends_at: new Date(now + 65 * 60_000).toISOString(),
      });
    }
    await runNudges(env, now, [on.id, off.id]);
    await runNudges(env, now, [on.id, off.id]); // again: still one message
    const rows = await nudgeRows(on.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.nudge_key).toMatch(/^block:/);
    expect(rows[0]!.text).toContain("Physics report");
    expect(await nudgeRows(off.id)).toHaveLength(0);
    expect(await unread(on.token)).toBe(1);
  });

  it("sends a water reminder once, even with check-ins off", async (ctx) => {
    if (!ready) ctx.skip();
    const u = await makeUser({ max_nudges_per_day: 0, water_every_min: 60 });
    const now = quietNow();
    await runNudges(env, now, [u.id]);
    await runNudges(env, now + 5 * 60_000, [u.id]); // same hour: nothing new
    const rows = await nudgeRows(u.id);
    expect(rows.map((r) => r.text)).toEqual(["Time for some water."]);
  });

  it("serves 25 users with due reminders and plans in far fewer than 50 requests", async (ctx) => {
    if (!ready) ctx.skip();
    const ids: string[] = [];
    for (let i = 0; i < 25; i++) {
      const { data, error } = await admin.auth.admin.createUser({ email: `nz-${crypto.randomUUID()}@example.test`, password: crypto.randomUUID(), email_confirm: true });
      if (error || !data.user) throw new Error("createUser failed");
      created.push(data.user.id);
      ids.push(data.user.id);
    }
    const now = quietNow();
    await admin.from("profiles").insert(ids.map((id) => ({
      user_id: id, display_name: "Sara", role_type: "student", timezone: "UTC", work_start: "00:00", work_end: "23:59",
      peak_focus: "morning", tone: "friendly", daily_focus_goal_min: 120, autonomy: "ask_first", blocked_sites: [],
    })));
    const plans = (await admin.from("plans").insert(ids.map((id) => ({ user_id: id, day: localDay(now, "UTC"), status: "approved" }))).select("id, user_id")).data!;
    const tasks = (await admin.from("tasks").insert(ids.map((id, i) => ({ user_id: id, title: `Task ${i}`, estimate_min: 60 }))).select("id, user_id, title")).data!;
    const blocks = await admin.from("schedule_blocks").insert(tasks.map((t) => ({
      user_id: t.user_id, plan_id: plans.find((p) => p.user_id === t.user_id)!.id, task_id: t.id, kind: "task", title: t.title,
      starts_at: new Date(now + 5 * 60_000).toISOString(), ends_at: new Date(now + 65 * 60_000).toISOString(),
    })));
    expect(blocks.error).toBeNull();
    await admin.from("reminders").insert(ids.map((id, i) => ({ user_id: id, text: `water ${i}`, remind_at: new Date(now - 1000).toISOString() })));

    const real = globalThis.fetch;
    let fetches = 0;
    globalThis.fetch = ((...a: Parameters<typeof fetch>) => {
      fetches += 1;
      return real(...a);
    }) as typeof fetch;
    let result;
    try {
      result = await runNudges(env, now, ids);
    } finally {
      globalThis.fetch = real;
    }
    console.log(`cron run for 25 users: ${fetches} requests`);
    expect(result).toEqual({ reminders: 25, nudges: 25 });
    expect(fetches).toBeLessThanOrEqual(15);

    for (const [i, id] of ids.entries()) {
      const texts = (await nudgeRows(id)).map((r) => r.text).sort();
      expect(texts).toHaveLength(2);
      expect(texts[0]).toContain(`"Task ${i}" starts at`);
      expect(texts[1]).toBe(`Reminder: water ${i}`);
    }
    const log = (await admin.from("agent_runs").select("kind").in("user_id", ids)).data!;
    expect(log.map((r) => r.kind).sort()).toEqual([...Array(25).fill("nudge"), ...Array(25).fill("reminder")]);
    expect(await runNudges(env, now, ids)).toEqual({ reminders: 0, nudges: 0 });
  }, 120_000);

  it("a user cannot read or clear another user's badge", async (ctx) => {
    if (!ready) ctx.skip();
    const a = await makeUser({ max_nudges_per_day: 0 });
    const b = await makeUser();
    await admin.from("reminders").insert({ user_id: a.id, text: "x", remind_at: new Date(Date.now() - 1000).toISOString() });
    await runNudges(env, Date.now(), [a.id]);
    expect(await unread(a.token)).toBe(1);
    const items = ((await (await call(a.token, "/api/nudges/unread")).json()) as { items: { id: string; text: string }[] }).items;
    expect(items).toHaveLength(1);
    expect(items[0]!.text).toBe("Reminder: x");
    expect(((await (await call(b.token, "/api/nudges/unread")).json()) as { items: unknown[] }).items).toEqual([]);
    await call(b.token, "/api/nudges/read", {});
    expect(await unread(a.token)).toBe(1);
    expect(await unread(b.token)).toBe(0);
  });
});
