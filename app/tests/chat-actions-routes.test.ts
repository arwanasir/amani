import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ModelCaller } from "../worker/intake";
import type { ModelResponse } from "../worker/llm";
import { chat, testHooks } from "../worker/routes/chat";
import type { AppEnv, Bindings } from "../worker/types";

/** Live database, throwaway users, FAKE model (no Groq quota used). Needs migrations 0003 and 0004. */
const e = process.env;
const configured = Boolean(e.SUPABASE_URL && e.SUPABASE_PUBLISHABLE_KEY && e.SUPABASE_SECRET_KEY);
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };

type Msg = { id: string; role: string; text: string; chips: string[]; card: { type: string; planId: string; kind?: string; view?: string; messageKind?: string } | null };

const saveTasks = (tasks: unknown[]): ModelResponse => ({
  text: null,
  toolCalls: [{ id: "c1", type: "function", function: { name: "save_tasks", arguments: JSON.stringify({ tasks }) } }],
  inputTokens: 100,
  outputTokens: 40,
  latencyMs: 5,
  rateLimit: {},
});
const task = (title: string, over: Record<string, unknown> = {}) => ({
  title,
  estimate_min: 30,
  deadline_date: null,
  priority: 2,
  start_time: null,
  estimate_guessed: false,
  ...over,
});

describe.skipIf(!configured)("chat actions (live database, fake model)", () => {
  const env = {
    SUPABASE_URL: e.SUPABASE_URL!,
    SUPABASE_PUBLISHABLE_KEY: e.SUPABASE_PUBLISHABLE_KEY!,
    SUPABASE_SECRET_KEY: e.SUPABASE_SECRET_KEY!,
    GROQ_API_KEY: "unused",
  } satisfies Bindings;
  const app = new Hono<AppEnv>().route("/api/chat", chat);
  let admin: SupabaseClient;
  let ready = false;
  const created: string[] = [];
  let calls = 0;

  const fakeModel = (...steps: (ModelResponse | Error)[]) => {
    calls = 0;
    testHooks.call = (async () => {
      const s = steps[calls++];
      if (!s) throw new Error("fake model called too often");
      if (s instanceof Error) throw s;
      return s;
    }) as ModelCaller;
  };

  async function makeUser(autonomy = "ask_first") {
    const email = `ca-${crypto.randomUUID()}@example.test`;
    const password = crypto.randomUUID();
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user) throw new Error("createUser failed");
    created.push(data.user.id);
    await admin.from("profiles").insert({
      user_id: data.user.id,
      display_name: "Sara",
      role_type: "student",
      timezone: "UTC",
      work_start: "00:00",
      work_end: "23:59",
      peak_focus: "morning",
      tone: "friendly",
      daily_focus_goal_min: 120,
      autonomy,
      blocked_sites: [],
    });
    const c = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, noSession);
    const s = await c.auth.signInWithPassword({ email, password });
    if (s.error || !s.data.session) throw new Error("signIn failed");
    return { id: data.user.id, token: s.data.session.access_token };
  }
  const call = (token: string, path: string, body?: unknown) =>
    app.request(
      path,
      {
        method: body === undefined ? "GET" : "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      env,
    );
  const say = async (token: string, text: string) => {
    const res = await call(token, "/api/chat", { text });
    expect(res.status).toBe(200);
    return ((await res.json()) as { messages: Msg[] }).messages;
  };
  const act = async (token: string, messageId: string, action: string) => {
    const res = await call(token, "/api/chat/action", { messageId, action });
    expect(res.status).toBe(200);
    return ((await res.json()) as { messages: Msg[] }).messages;
  };
  const plansOf = async (id: string) =>
    ((await admin.from("plans").select("status").eq("user_id", id).order("created_at")).data ?? []).map((p) => p.status as string);

  beforeAll(async () => {
    admin = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, noSession);
    const probe = await admin.from("messages").select("card").limit(1);
    ready = !probe.error;
  });
  beforeEach(() => {
    testHooks.call = undefined;
  });
  afterAll(async () => {
    testHooks.call = undefined;
    for (const id of created) await admin?.auth.admin.deleteUser(id);
  });

  async function approvedDay(u: { id: string; token: string }) {
    await call(u.token, "/api/chat"); // greeting
    await say(u.token, "Great");
    fakeModel(saveTasks([task("Write report", { estimate_guessed: true }), task("Email Sam", { estimate_guessed: true })]));
    await say(u.token, "write my report and email Sam");
    const planned = await say(u.token, "Skip, plan it now");
    await act(u.token, planned.at(-1)!.id, "approve");
    expect(await plansOf(u.id)).toEqual(["approved"]);
  }

  it("\"I'm behind\" re-plans in the chat: a re-plan card, no Change button, nothing applied until approved", async (ctx) => {
    if (!ready) ctx.skip();
    const u = await makeUser();
    await approvedDay(u);
    const before = calls;
    const r = await say(u.token, "I'm behind");
    expect(calls).toBe(before); // no model call
    const m = r.at(-1)!;
    expect(m.card).toMatchObject({ type: "plan", kind: "replan", messageKind: "proposed" });
    expect(m.text).toContain("Nothing changes until you approve it.");
    expect((await plansOf(u.id)).filter((s) => s === "approved")).toHaveLength(1); // the approved plan stays
    const change = await act(u.token, m.id, "change");
    expect(change.at(-1)!.text).toContain("To change this plan");
  });

  it("\"I finished <task>\" marks exactly that task done; an unknown task lists the open ones", async (ctx) => {
    if (!ready) ctx.skip();
    const u = await makeUser();
    await approvedDay(u);
    const r = await say(u.token, "I finished the write report");
    expect(r.at(-1)!.text).toContain('Marked "Write report" as done.');
    const { data } = await admin.from("tasks").select("title, status").eq("user_id", u.id);
    expect(data!.find((t) => t.title === "Write report")!.status).toBe("done");
    expect(data!.find((t) => t.title === "Email Sam")!.status).not.toBe("done");
    const unk = await say(u.token, "I finished the gym");
    expect(unk.at(-1)!.chips).toEqual(["I finished Email Sam"]);
  });

  it("a check-in with no approved plan says so and changes nothing", async (ctx) => {
    if (!ready) ctx.skip();
    const u = await makeUser();
    await call(u.token, "/api/chat");
    await say(u.token, "Great");
    const r = await say(u.token, "I'm behind");
    expect(r.at(-1)!.text).toContain("no approved plan");
    expect(await plansOf(u.id)).toEqual([]);
  });

  it("settings by chat: goal and nudges change, and the reply states before and after", async (ctx) => {
    if (!ready) ctx.skip();
    const u = await makeUser();
    await call(u.token, "/api/chat");
    await say(u.token, "Great");
    const g = await say(u.token, "set my daily goal to 3 hours");
    expect(g.at(-1)!.text).toBe("Daily focus goal changed from 2h to 3h.");
    const n = await say(u.token, "turn off nudges");
    expect(n.at(-1)!.text).toContain("Nudges are off now");
    const { data } = await admin.from("profiles").select("daily_focus_goal_min, max_nudges_per_day").eq("user_id", u.id).single();
    expect(data).toEqual({ daily_focus_goal_min: 180, max_nudges_per_day: 0 });
  });

  it("adds a recurring commitment, rejects an unclear one, opens the Focus Room, summarises with no model call", async (ctx) => {
    if (!ready) ctx.skip();
    const u = await makeUser();
    await call(u.token, "/api/chat");
    await say(u.token, "Great");
    const c = await say(u.token, "add gym every monday and wednesday 17:00 to 18:30");
    expect(c.at(-1)!.text).toContain("Added: gym, Monday, Wednesday, 17:00-18:30.");
    const { data } = await admin.from("fixed_commitments").select("title, days_of_week").eq("user_id", u.id);
    expect(data).toEqual([{ title: "gym", days_of_week: [1, 3] }]);
    const bad = await say(u.token, "add yoga every friday");
    expect(bad.at(-1)!.text).toContain("I need the days and the time");
    expect(((await admin.from("fixed_commitments").select("id").eq("user_id", u.id)).data ?? []).length).toBe(1);

    const f = await say(u.token, "start focus");
    expect(f.at(-1)!.card).toMatchObject({ type: "open", view: "focus" });
    fakeModel(); // any model call would throw
    const s = await say(u.token, "how did I do?");
    expect(s.at(-1)!.text).toContain("Nothing is logged yet today");
    expect(calls).toBe(0);
  });
});
