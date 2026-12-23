import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ModelCaller } from "../worker/intake";
import type { ModelResponse } from "../worker/llm";
import { ModelError } from "../worker/llm";
import { chat, testHooks } from "../worker/routes/chat";
import type { AppEnv, Bindings } from "../worker/types";

/** Live database, throwaway users, FAKE model (no Groq quota used). Needs migrations 0003 and 0004. */
const e = process.env;
const configured = Boolean(e.SUPABASE_URL && e.SUPABASE_PUBLISHABLE_KEY && e.SUPABASE_SECRET_KEY);
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };

type Msg = { id: string; role: string; text: string; chips: string[]; card: { type: string; planId: string; kind?: string; view?: string; messageKind?: string } | null };

const toolCall = (text: string | null, name: string, args: unknown): ModelResponse => ({
  text,
  toolCalls: [{ id: "t1", type: "function", function: { name, arguments: JSON.stringify(args) } }],
  inputTokens: 200,
  outputTokens: 50,
  latencyMs: 5,
  rateLimit: {},
});
const chatText = (text: string): ModelResponse => ({ text, toolCalls: [], inputTokens: 150, outputTokens: 30, latencyMs: 5, rateLimit: {} });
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

describe.skipIf(!configured)("companion chat (live database, fake model)", () => {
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
  let sent = "";

  const fakeModel = (...steps: (ModelResponse | Error)[]) => {
    calls = 0;
    testHooks.companion = (async (...args: unknown[]) => {
      sent = JSON.stringify(args);
      const s = steps[calls++];
      if (!s) throw new Error("fake model called too often");
      if (s instanceof Error) throw s;
      return s;
    }) as ModelCaller;
  };

  async function makeUser(autonomy = "ask_first") {
    const email = `co-${crypto.randomUUID()}@example.test`;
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
  const plansOf = async (id: string) =>
    ((await admin.from("plans").select("status").eq("user_id", id).order("created_at")).data ?? []).map((p) => p.status as string);

  beforeAll(async () => {
    admin = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, noSession);
    const probe = await admin.from("messages").select("card").limit(1);
    ready = !probe.error;
  });
  beforeEach(() => {
    testHooks.call = undefined;
    testHooks.companion = undefined;
  });
  afterAll(async () => {
    testHooks.call = undefined;
    testHooks.companion = undefined;
    for (const id of created) await admin?.auth.admin.deleteUser(id);
  });

  const ready0 = async (u: { token: string }) => {
    await call(u.token, "/api/chat"); // greeting
  };

  it("small talk goes to the model and nothing is changed; the run is logged as chat", async (ctx) => {
    if (!ready) ctx.skip();
    const u = await makeUser();
    await ready0(u);
    fakeModel(chatText("Hey Sara! Sounds like a long week. Want to talk it through or sort the day?"));
    const r = await say(u.token, "ugh i am so tired today");
    expect(r.at(-1)!.text).toContain("long week");
    expect(r.at(-1)!.card).toBeNull();
    expect(await plansOf(u.id)).toEqual([]);
    const { data } = await admin.from("agent_runs").select("kind, status, input_tokens").eq("user_id", u.id);
    expect(data).toEqual([{ kind: "chat", status: "ok", input_tokens: 150 }]);
  });

  it("every model turn carries the role, peak time, tone and today's commitments", async (ctx) => {
    if (!ready) ctx.skip();
    const u = await makeUser();
    await admin.from("fixed_commitments").insert({ user_id: u.id, title: "Physics lab", days_of_week: [0, 1, 2, 3, 4, 5, 6], start_time: "14:00", end_time: "16:00" });
    await ready0(u);
    fakeModel(chatText("Good to hear."));
    await say(u.token, "i had a nice walk");
    for (const part of ["role student", "focuses best in the morning", "tone friendly", "Physics lab", "Never ask for information you already have"]) expect(sent).toContain(part);
  });

  it("plan_day: friendly line first, then the code-built plan card, still only a proposal", async (ctx) => {
    if (!ready) ctx.skip();
    const u = await makeUser();
    await ready0(u);
    fakeModel(toolCall("On it! Here's a first draft.", "plan_day", { tasks: [task("Write report", { estimate_min: 60 }), task("Call mom")] }));
    const r = await say(u.token, "i need to write my report and call mom");
    const texts = r.filter((m) => m.role === "agent").map((m) => m.text);
    expect(texts[0]).toBe("On it! Here's a first draft.");
    expect(texts[1]).toContain("Nothing is applied until you approve it.");
    expect(r.at(-1)!.card).toMatchObject({ type: "plan", messageKind: "proposed" });
    expect(await plansOf(u.id)).toEqual(["proposed"]);
  });

  it("a claim with no tool behind it gets an honest note", async (ctx) => {
    if (!ready) ctx.skip();
    const u = await makeUser();
    await ready0(u);
    fakeModel(chatText("Done! I've added the gym to your schedule."));
    const r = await say(u.token, "put the gym in my day");
    expect(r.at(-1)!.text).toContain("I haven't changed anything yet");
  });

  it("set_reminder, update_settings and check_in tools do real, validated work", async (ctx) => {
    if (!ready) ctx.skip();
    const u = await makeUser();
    await ready0(u);
    fakeModel(toolCall(null, "set_reminder", { what: "call mom", minutes_from_now: 30 }));
    const rem = await say(u.token, "remind me to call mom in half an hour");
    expect(rem.at(-1)!.text).toContain("Reminder set");
    expect(((await admin.from("reminders").select("text").eq("user_id", u.id)).data ?? []).map((x) => x.text)).toEqual(["call mom"]);

    fakeModel(toolCall("Sure!", "update_settings", { daily_focus_goal_min: 200, work_start: "10:00", work_end: "09:00" }));
    const set = await say(u.token, "can you bump my goal to 200 minutes and hours 10 to 9");
    expect(set.map((m) => m.text).join("\n")).toContain("Daily focus goal changed from 2h to 3h 20m.");
    expect(set.map((m) => m.text).join("\n")).toContain("Working hours need an end time after the start time");

    fakeModel(toolCall(null, "check_in", { status: "behind", finished: [] }));
    const ci = await say(u.token, "im running late");
    expect(ci.at(-1)!.text).toContain("no approved plan");
  });

  it("crisis text never reaches the model; invalid tool arguments are ignored", async (ctx) => {
    if (!ready) ctx.skip();
    const u = await makeUser();
    await ready0(u);
    fakeModel(); // any model call would throw
    const r = await say(u.token, "I want to kill myself");
    expect(r.at(-1)!.text).toContain("not the right help");
    expect(calls).toBe(0);

    fakeModel(toolCall(null, "update_settings", { daily_focus_goal_min: 99999 }), chatText("Okay, tell me more."));
    const bad = await say(u.token, "set my goal to a million");
    expect(bad.at(-1)!.role).toBe("agent"); // fell back to the scripted turn instead of crashing
    expect((await admin.from("profiles").select("daily_focus_goal_min").eq("user_id", u.id).single()).data!.daily_focus_goal_min).toBe(120);
  });

  it("by rules: tomorrow at 9 + am saves the right time, and focus for N minutes starts a session", async (ctx) => {
    if (!ready) ctx.skip();
    const u = await makeUser();
    await ready0(u);
    fakeModel(); // no model call is allowed here
    const asked = await say(u.token, "remind me tomorrow at 9");
    expect(asked.at(-1)!.chips).toEqual(["am", "pm"]);
    const done = await say(u.token, "am");
    expect(done.at(-1)!.text).toContain("09:00 tomorrow");
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const rem = (await admin.from("reminders").select("remind_at").eq("user_id", u.id)).data!;
    expect(rem.map((x) => new Date(x.remind_at as string).toISOString())).toEqual([`${tomorrow}T09:00:00.000Z`]);

    const f = await say(u.token, "focus for 25 minutes");
    expect(f.at(-1)!.card).toMatchObject({ type: "open", view: "focus", auto: true });
    const s = (await admin.from("focus_sessions").select("planned_min, ended_at").eq("user_id", u.id)).data;
    expect(s).toEqual([{ planned_min: 25, ended_at: null }]);
    expect((await say(u.token, "focus for 10 minutes")).at(-1)!.text).toContain("already running");
    expect(calls).toBe(0);
  });

  it("stops calling the model after 5 chat turns in a minute, and logs the real model and tool arguments", async (ctx) => {
    if (!ready) ctx.skip();
    const u = await makeUser();
    await ready0(u);
    fakeModel({ ...toolCall("Ok", "set_reminder", { what: "stretch", minutes_from_now: 10 }), model: "gemini-3.6-flash" });
    await say(u.token, "ping me to stretch in a bit");
    const { data } = await admin.from("agent_runs").select("model, list_cost_usd, tool_calls").eq("user_id", u.id).single();
    expect(data!.model).toBe("gemini-3.6-flash");
    expect(Number(data!.list_cost_usd)).toBeGreaterThan(0);
    expect(JSON.stringify(data!.tool_calls)).toContain("stretch");

    fakeModel(...Array.from({ length: 4 }, () => chatText("Sure.")));
    for (let i = 0; i < 4; i++) await say(u.token, `tell me something nice ${i}`);
    fakeModel(); // a sixth call would throw inside the fake
    const sixth = await say(u.token, "and one more thing");
    expect(calls).toBe(0);
    expect(sixth.at(-1)!.text).toContain("I'm in simple mode right now.");
  });

  it("over the daily cap, or if the model is down, the scripted chat still answers", async (ctx) => {
    if (!ready) ctx.skip();
    const u = await makeUser();
    await ready0(u);
    // The scripted planning turn needs a model too: fake it so the real one is never called.
    testHooks.call = (async () => saveTasks([task("Write report", { start_time: "10:00", deadline_date: null })])) as ModelCaller;
    fakeModel(new ModelError("model_http_429", 429), new ModelError("model_http_429", 429));
    await say(u.token, "Great"); // greeting question, answered by the scripted chat while the model is down
    const down = await say(u.token, "write my report at 10");
    expect(down.at(-1)!.card).toMatchObject({ type: "plan" });
    expect(down.at(-1)!.text).toContain("I'm in simple mode right now.");

    const u2 = await makeUser();
    await ready0(u2);
    await admin.from("agent_runs").insert(Array.from({ length: 30 }, () => ({ user_id: u2.id, kind: "chat", status: "ok", input: {}, tool_calls: [], output: {}, model: "chain" })));
    fakeModel(chatText("should not be called"));
    await say(u2.token, "Great");
    const capped = await say(u2.token, "write my report at 10");
    expect(calls).toBe(0);
    expect(capped.at(-1)!.card).toMatchObject({ type: "plan" });
    expect(capped.at(-1)!.text).toContain("I'm in simple mode right now.");
  });
});
