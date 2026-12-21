import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ModelCaller } from "../worker/intake";
import { ModelError } from "../worker/llm";
import type { ModelResponse } from "../worker/llm";
import { chat, testHooks } from "../worker/routes/chat";
import type { AppEnv, Bindings } from "../worker/types";

/** Live database, throwaway users, FAKE model (no Groq quota used). Needs migrations 0003 and 0004. */
const e = process.env;
const configured = Boolean(e.SUPABASE_URL && e.SUPABASE_PUBLISHABLE_KEY && e.SUPABASE_SECRET_KEY);
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };

type Msg = { id: string; role: string; text: string; chips: string[]; card: { type: string; planId: string; original: string } | null };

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

describe.skipIf(!configured)("chat planning (live database, fake model)", () => {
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

  const useModel = (...steps: (ModelResponse | Error)[]) => {
    calls = 0;
    testHooks.call = (async () => {
      const s = steps[calls++];
      if (!s) throw new Error("fake model called too often");
      if (s instanceof Error) throw s;
      return s;
    }) as ModelCaller;
  };

  async function makeUser(autonomy = "ask_first") {
    const email = `cp-${crypto.randomUUID()}@example.test`;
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
  const runsOf = async (id: string) =>
    ((await admin.from("agent_runs").select("kind, status").eq("user_id", id).order("created_at")).data ?? []) as { kind: string; status: string }[];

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

  it("asks one follow-up, skip plans WITHOUT a second model call, approve applies the plan", async (ctx) => {
    if (!ready) ctx.skip();
    const u = await makeUser();
    await call(u.token, "/api/chat"); // greeting
    await say(u.token, "Great"); // how are you -> ask_today
    useModel(saveTasks([task("Write report", { estimate_guessed: true })]));

    const q = await say(u.token, "write my report");
    expect(q.at(-1)!.text).toContain("quick question");
    expect(q.at(-1)!.chips).toContain("Skip, plan it now");
    expect(await plansOf(u.id)).toEqual([]); // nothing saved yet

    const planned = await say(u.token, "Skip, plan it now");
    expect(calls).toBe(1); // skip reused the tasks: still only ONE model call
    const cardMsg = planned.at(-1)!;
    expect(cardMsg.card).toMatchObject({ type: "plan", original: "write my report" });
    expect(cardMsg.text).toContain("Nothing is applied until you approve it.");
    expect(await plansOf(u.id)).toEqual(["proposed"]);

    const why = await act(u.token, cardMsg.id, "why");
    expect(why.at(-1)!.text.length).toBeGreaterThan(10);
    expect(await plansOf(u.id)).toEqual(["proposed"]); // "why" changes nothing

    const ok = await act(u.token, cardMsg.id, "approve");
    expect(ok.at(-1)!.text).toContain("Approved");
    expect(await plansOf(u.id)).toEqual(["approved"]);

    // Approving again is refused honestly, and a new day text cannot replace an approved plan.
    const again = await act(u.token, cardMsg.id, "approve");
    expect(again.at(-1)!.text).toContain("isn't waiting for a decision");
    const blocked = await say(u.token, "something else");
    expect(blocked.at(-1)!.text).toContain("already approved");
    expect(calls).toBe(1);

    const runs = await runsOf(u.id);
    expect(runs.filter((r) => r.kind === "intake")).toHaveLength(1); // the read
    expect(runs.filter((r) => r.kind === "schedule")).toHaveLength(1); // the plan built from it
  });

  it("answering the follow-up re-reads once and never asks again", async (ctx) => {
    if (!ready) ctx.skip();
    const u = await makeUser();
    await call(u.token, "/api/chat");
    await say(u.token, "Okay");
    useModel(
      saveTasks([task("Study", { estimate_guessed: true })]),
      saveTasks([task("Study", { estimate_min: 90, deadline_date: "2099-01-01" })]),
    );
    await say(u.token, "study");
    const planned = await say(u.token, "90 minutes, due whenever");
    expect(calls).toBe(2);
    expect(planned.at(-1)!.card).not.toBeNull();
    expect(await plansOf(u.id)).toEqual(["proposed"]);
  });

  it("Change re-plans from the original text and supersedes the old proposal", async (ctx) => {
    if (!ready) ctx.skip();
    const u = await makeUser();
    await call(u.token, "/api/chat");
    await say(u.token, "Okay");
    useModel(
      saveTasks([task("Email advisor", { deadline_date: "2099-01-01" })]),
      saveTasks([task("Email advisor", { deadline_date: "2099-01-01" }), task("Gym", { start_time: "23:00" })]),
    );
    const first = (await say(u.token, "email my advisor")).at(-1)!;
    expect(first.card).not.toBeNull();
    const ask = (await act(u.token, first.id, "change")).at(-1)!;
    expect(ask.text).toContain("What would you like to change?");
    const second = (await say(u.token, "add gym at 11pm")).at(-1)!;
    expect(second.card!.planId).not.toBe(first.card!.planId);
    expect(await plansOf(u.id)).toEqual(["superseded", "proposed"]);
    expect(JSON.stringify(await admin.from("agent_runs").select("input").eq("user_id", u.id))).toContain("Change requested by the user: add gym at 11pm");
  });

  it("model failure keeps everything unchanged and says so", async (ctx) => {
    if (!ready) ctx.skip();
    const u = await makeUser();
    await call(u.token, "/api/chat");
    await say(u.token, "Okay");
    const down = new ModelError("provider down", 400);
    useModel(down);
    const r = await say(u.token, "plan my day please");
    expect(r.at(-1)!.text).toContain("unchanged");
    expect(r.at(-1)!.card).toBeNull();
    expect(await plansOf(u.id)).toEqual([]);
    expect(
      ((await admin.from("tasks").select("id").eq("user_id", u.id)).data ?? []).length,
    ).toBe(0);
    expect((await runsOf(u.id)).some((x) => x.status === "failed")).toBe(true);
  });

  it("a crisis message gets the fixed safe reply and never reaches the model", async (ctx) => {
    if (!ready) ctx.skip();
    const u = await makeUser();
    await call(u.token, "/api/chat");
    await say(u.token, "Okay");
    useModel();
    const r = await say(u.token, "I want to die");
    expect(r.at(-1)!.text).toContain("crisis line");
    expect(calls).toBe(0);
  });

  it("auto mode applies a clean plan and says so; another user cannot press my buttons", async (ctx) => {
    if (!ready) ctx.skip();
    const u = await makeUser("auto");
    const other = await makeUser();
    await call(u.token, "/api/chat");
    await say(u.token, "Okay");
    useModel(saveTasks([task("Read", { deadline_date: "2099-01-01" })]));
    const m = (await say(u.token, "read a chapter")).at(-1)!;
    expect(m.text).toContain("applied it automatically");
    expect(await plansOf(u.id)).toEqual(["approved"]);
    const res = await call(other.token, "/api/chat/action", { messageId: m.id, action: "reject" });
    expect(res.status).toBe(404);
    expect(await plansOf(u.id)).toEqual(["approved"]);
  });
});
