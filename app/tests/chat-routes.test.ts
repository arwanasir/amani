import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chat } from "../worker/routes/chat";
import { profile } from "../worker/routes/profile";
import type { AppEnv, Bindings } from "../worker/types";

/** Live database, throwaway users, no model calls. Skips itself until migration 0003 is applied. */
const e = process.env;
const configured = Boolean(e.SUPABASE_URL && e.SUPABASE_PUBLISHABLE_KEY && e.SUPABASE_SECRET_KEY);
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };

type Msg = { role: string; text: string; chips: string[] };

describe.skipIf(!configured)("chat routes (live database)", () => {
  const env = {
    SUPABASE_URL: e.SUPABASE_URL!,
    SUPABASE_PUBLISHABLE_KEY: e.SUPABASE_PUBLISHABLE_KEY!,
    SUPABASE_SECRET_KEY: e.SUPABASE_SECRET_KEY!,
    GROQ_API_KEY: "unused",
  } satisfies Bindings;
  const app = new Hono<AppEnv>().route("/api/chat", chat).route("/api/profile", profile);
  let admin: SupabaseClient;
  let ready = false;
  const created: string[] = [];
  let a = { id: "", token: "" };
  let b = { id: "", token: "" };

  async function makeUser() {
    const email = `chat-${crypto.randomUUID()}@example.test`;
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
  const say = async (token: string, text: string) => {
    const res = await call("POST", "/api/chat", token, { text, tz: "Africa/Addis_Ababa" });
    expect(res.status).toBe(200);
    return (await res.json()) as { messages: Msg[]; profileChanged: boolean };
  };

  beforeAll(async () => {
    admin = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, noSession);
    const probe = await admin.from("messages").select("id").limit(1);
    ready = !probe.error;
    if (!ready) return;
    a = await makeUser();
    b = await makeUser();
  });
  afterAll(async () => {
    for (const id of created) await admin?.auth.admin.deleteUser(id);
  });

  it("needs a token", async (ctx) => {
    if (!ready) ctx.skip();
    expect((await app.request("/api/chat", {}, env)).status).toBe(401);
  });

  it("new user: greets with the first question, then onboarding by chat saves a real profile", async (ctx) => {
    if (!ready) ctx.skip();
    const open = await call("GET", "/api/chat?tz=Africa/Addis_Ababa", a.token);
    const first = (await open.json()) as { messages: Msg[]; needsProfile: boolean };
    expect(first.needsProfile).toBe(true);
    expect(first.messages).toHaveLength(1);
    expect(first.messages[0]!.text).toContain("What should I call you?");

    // Opening again does not repeat the question.
    const again = (await (await call("GET", "/api/chat", a.token)).json()) as { messages: Msg[] };
    expect(again.messages).toHaveLength(1);

    let last: { messages: Msg[]; profileChanged: boolean } | null = null;
    for (const answer of ["Sara", "Student", "8am - 4pm", "Morning", "Gentle", "2 hours", "Instagram, TikTok"]) {
      last = await say(a.token, answer);
    }
    expect(last!.profileChanged).toBe(true);
    expect(last!.messages.at(-1)!.text).toContain("Sara");

    const p = (await (await call("GET", "/api/profile", a.token)).json()) as { profile: Record<string, unknown> };
    expect(p.profile).toMatchObject({
      displayName: "Sara",
      roleType: "student",
      workStart: "08:00",
      workEnd: "16:00",
      tone: "gentle",
      dailyFocusGoalMin: 120,
      autonomy: "ask_first",
      blockedSites: ["instagram.com", "tiktok.com"],
      timezone: "Africa/Addis_Ababa",
    });

    // The whole conversation survived and comes back in order.
    const all = (await (await call("GET", "/api/chat", a.token)).json()) as { messages: Msg[] };
    expect(all.messages.length).toBe(1 + 7 * 2 - 0);
    expect(all.messages[0]!.role).toBe("agent");
    expect(all.messages[1]!.role).toBe("user");
  });

  it("a bad answer repeats the question and saves nothing", async (ctx) => {
    if (!ready) ctx.skip();
    await call("GET", "/api/chat?tz=UTC", b.token);
    await say(b.token, "Omar");
    const r = await say(b.token, "gibberish");
    expect(r.profileChanged).toBe(false);
    expect(r.messages.at(-1)!.text).toContain("Pick one");
    const p = (await (await call("GET", "/api/profile", b.token)).json()) as { profile: unknown };
    expect(p.profile).toBeNull();
  });

  it("users cannot see each other's messages", async (ctx) => {
    if (!ready) ctx.skip();
    const mineB = (await (await call("GET", "/api/chat", b.token)).json()) as { messages: Msg[] };
    expect(JSON.stringify(mineB)).not.toContain("Sara");
  });

  it("rejects empty or oversized messages", async (ctx) => {
    if (!ready) ctx.skip();
    expect((await call("POST", "/api/chat", a.token, { text: "   " })).status).toBe(400);
    expect((await call("POST", "/api/chat", a.token, { text: "x".repeat(501) })).status).toBe(400);
  });
});
