import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runNudges } from "../worker/nudge-run";
import { forgetFact, rememberFact } from "../worker/facts";
import type { ModelCaller } from "../worker/intake";
import { chat, testHooks } from "../worker/routes/chat";
import { days } from "../worker/routes/days";
import { memory } from "../worker/routes/memory";
import { addDays } from "../worker/summary";
import { localDay, localToUtc } from "../worker/time";
import type { AppEnv, Bindings } from "../worker/types";

/** Live database, throwaway users, no model calls. Skips itself until migration 0008 is applied. */
const e = process.env;
const configured = Boolean(e.SUPABASE_URL && e.SUPABASE_PUBLISHABLE_KEY && e.SUPABASE_SECRET_KEY);
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };
const tz = "Africa/Addis_Ababa";

describe.skipIf(!configured)("daily memory (live database)", () => {
  const env = {
    SUPABASE_URL: e.SUPABASE_URL!,
    SUPABASE_PUBLISHABLE_KEY: e.SUPABASE_PUBLISHABLE_KEY!,
    SUPABASE_SECRET_KEY: e.SUPABASE_SECRET_KEY!,
    GROQ_API_KEY: "unused",
  } satisfies Bindings;
  const app = new Hono<AppEnv>().route("/api/chat", chat).route("/api/days", days).route("/api/memory", memory);
  let admin: SupabaseClient;
  let ready = false;
  const created: string[] = [];
  let a = { id: "", token: "" };
  let b = { id: "", token: "", db: null as unknown as SupabaseClient };

  const yesterday = () => addDays(localDay(Date.now(), tz), -1);
  const at = (hhmm: string) => new Date(localToUtc(yesterday(), hhmm, tz)).toISOString();

  async function makeUser() {
    const email = `memory-${crypto.randomUUID()}@example.test`;
    const password = crypto.randomUUID();
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user) throw new Error("createUser failed");
    created.push(data.user.id);
    const c = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, noSession);
    const s = await c.auth.signInWithPassword({ email, password });
    if (s.error || !s.data.session) throw new Error("signIn failed");
    return { id: data.user.id, token: s.data.session.access_token, db: c };
  }
  const insert = async (table: string, row: Record<string, unknown>) => {
    const { data, error } = await admin.from(table).insert(row).select().single();
    if (error) throw new Error(`insert ${table}: ${error.message}`);
    return data as { id: string };
  };
  const open = async (token: string) => {
    const res = await app.request(`/api/chat?tz=${tz}`, { headers: { authorization: `Bearer ${token}` } }, env);
    expect(res.status).toBe(200);
    return ((await res.json()) as { messages: { role: string; text: string }[] }).messages;
  };

  /** A user with yesterday behind them: an approved plan (one task done, one not), focus and chat. */
  async function seedYesterday(userId: string) {
    await insert("profiles", { user_id: userId, display_name: "Sara", role_type: "student", timezone: tz });
    const report = await insert("tasks", { user_id: userId, title: "Write report", estimate_min: 60, status: "scheduled" });
    const notes = await insert("tasks", { user_id: userId, title: "Read notes", estimate_min: 30, status: "done" });
    const plan = await insert("plans", { user_id: userId, day: yesterday(), status: "approved" });
    for (const [task, title, from, to] of [[report, "Write report", "09:00", "10:00"], [notes, "Read notes", "10:15", "10:45"]] as const) {
      await insert("schedule_blocks", { user_id: userId, plan_id: plan.id, task_id: task.id, kind: "task", title, starts_at: at(from), ends_at: at(to) });
    }
    await insert("focus_sessions", { user_id: userId, task_id: notes.id, planned_min: 30, actual_min: 30, started_at: at("10:15"), ended_at: at("10:45") });
    await insert("messages", { user_id: userId, role: "agent", text: "An old message from yesterday", created_at: at("09:00") });
  }

  beforeAll(async () => {
    admin = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, noSession);
    ready = !(await admin.from("daily_summaries").select("day").limit(1)).error;
    if (!ready) return;
    a = await makeUser();
    b = await makeUser();
    await seedYesterday(a.id);
  });
  afterAll(async () => {
    for (const id of created) await admin?.auth.admin.deleteUser(id);
  });

  it("a new day greets by name, mentions what is still open, and shows only today", async (ctx) => {
    if (!ready) ctx.skip();
    const messages = await open(a.token);
    expect(messages).toHaveLength(1);
    const text = messages[0]!.text;
    expect(text).toContain("Sara");
    expect(text).not.toMatch(/call you|your name/i);
    expect(text).toContain("Still open from yesterday: Write report.");
    expect(text).toContain("finished Read notes");
    // The old message is hidden, not deleted.
    const { count } = await admin.from("messages").select("id", { count: "exact", head: true }).eq("user_id", a.id);
    expect(count).toBe(2);
    // Opening again neither greets nor summarises twice.
    expect(await open(a.token)).toHaveLength(1);
    const { data } = await admin.from("daily_summaries").select("day").eq("user_id", a.id);
    expect(data).toEqual([{ day: yesterday() }]);
  });

  it("a reminder set yesterday still fires today", async (ctx) => {
    if (!ready) ctx.skip();
    await insert("reminders", { user_id: a.id, text: "Call Abel", remind_at: new Date(Date.now() - 60_000).toISOString(), created_at: at("20:00") });
    expect((await runNudges(env, Date.now(), [a.id])).reminders).toBe(1);
    // A check-in may follow it, depending on the time of day.
    expect((await open(a.token)).map((m) => m.text).join(" | ")).toContain("Call Abel");
  });

  it("a deleted fact is gone from what the model is given", async (ctx) => {
    if (!ready) ctx.skip();
    const u = await makeUser();
    await insert("profiles", { user_id: u.id, display_name: "Sara", timezone: tz });
    expect(await rememberFact(u.db, u.id, "best friend", "Abel", "person")).toBe("saved");
    let sent = "";
    testHooks.companion = (async (...args: unknown[]) => {
      sent = JSON.stringify(args);
      return { text: "Hello", toolCalls: [], inputTokens: 1, outputTokens: 1, latencyMs: 1, rateLimit: {} };
    }) as ModelCaller;
    const say = () =>
      app.request("/api/chat", { method: "POST", headers: { authorization: `Bearer ${u.token}`, "content-type": "application/json" }, body: JSON.stringify({ text: "how are things", tz }) }, env);
    await open(u.token);
    expect((await say()).status).toBe(200);
    expect(sent).toContain("(person) best friend: Abel");
    expect(await forgetFact(u.db, u.id, "best friend")).toBe(1);
    sent = "";
    expect((await say()).status).toBe(200);
    expect(sent).toContain("You remember no extra facts");
    expect(sent).not.toContain("best friend: Abel");
    const runs = await admin.from("agent_runs").select("input").eq("user_id", u.id).eq("kind", "chat").limit(1);
    expect((runs.data![0]!.input as { contextTokens: { facts: number } }).contextTokens).toHaveProperty("messages");
    testHooks.companion = undefined;
  });

  const call = async (token: string, method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }, env);
    return { status: res.status, body: (await res.json()) as { days: { day: string; summary: string | null; focusedMin: number }[] } };
  };
  const count = async (table: string, userId: string) => (await admin.from(table).select("*", { count: "exact", head: true }).eq("user_id", userId)).count;

  it("a deleted day loses its chat and summary, keeps its plan, and is not rebuilt", async (ctx) => {
    if (!ready) ctx.skip();
    const u = await makeUser();
    await seedYesterday(u.id);
    expect((await call(u.token, "GET", "/api/days")).body.days).toEqual([{ day: yesterday(), focusedMin: 30, summary: expect.stringContaining("Still open: Write report") }]);
    expect((await call(u.token, "DELETE", `/api/days/${localDay(Date.now(), tz)}`)).status).toBe(400);
    expect((await call(u.token, "DELETE", `/api/days/${yesterday()}`)).status).toBe(200);
    expect((await call(u.token, "GET", "/api/days")).body.days).toEqual([]);
    expect(await count("messages", u.id)).toBe(0);
    expect(await count("plans", u.id)).toBe(1);
    expect(await count("focus_sessions", u.id)).toBe(1);
    const { data } = await admin.from("daily_summaries").select("summary, hidden").eq("user_id", u.id);
    expect(data).toEqual([{ summary: "", hidden: true }]);
  });

  it("forget everything erases facts, chat and summaries, and keeps tasks and today's check-ins", async (ctx) => {
    if (!ready) ctx.skip();
    const u = await makeUser();
    await seedYesterday(u.id);
    expect(await rememberFact(u.db, u.id, "best friend", "Abel", "person")).toBe("saved");
    await insert("messages", { user_id: u.id, role: "agent", text: "A check-in sent today", nudge_key: "test:today" });
    await call(u.token, "GET", "/api/days");
    expect((await call(u.token, "DELETE", "/api/memory", {})).status).toBe(400);
    expect((await call(u.token, "DELETE", "/api/memory", { confirm: "FORGET" })).status).toBe(200);
    expect(await count("facts", u.id)).toBe(0);
    expect(await count("tasks", u.id)).toBe(2);
    expect((await admin.from("messages").select("text").eq("user_id", u.id)).data).toEqual([{ text: "A check-in sent today" }]);
    expect((await call(u.token, "GET", "/api/days")).body.days).toEqual([]);
    expect((await admin.from("daily_summaries").select("summary, hidden").eq("user_id", u.id)).data).toEqual([{ summary: "", hidden: true }]);
    // Another user's data is untouched.
    expect(await count("plans", a.id)).toBe(1);
  });

  it("another user cannot read the memory, and account deletion removes all of it", async (ctx) => {
    if (!ready) ctx.skip();
    await insert("facts", { user_id: a.id, key: "best friend", value: "Abel", category: "person" });
    for (const table of ["daily_summaries", "facts", "messages"]) {
      expect((await b.db.from(table).select("user_id").eq("user_id", a.id)).data).toEqual([]);
      expect(await count(table, a.id)).toBeGreaterThan(0);
    }
    expect((await admin.auth.admin.deleteUser(a.id)).error).toBeNull();
    for (const table of ["profiles", "daily_summaries", "facts", "messages", "reminders", "tasks", "plans", "focus_sessions", "agent_runs"]) {
      expect(await count(table, a.id), table).toBe(0);
    }
  });
});
