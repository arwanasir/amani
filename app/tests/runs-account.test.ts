import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { account } from "../worker/routes/account";
import { describeRun, runs, summarize } from "../worker/routes/runs";
import type { AppEnv, Bindings } from "../worker/types";

describe("describeRun", () => {
  it("shows tools and reply for chat rows, and the changed fields for settings rows", () => {
    expect(describeRun("chat", [{ name: "set_reminder", arguments: '{"what":"x"}' }], { shown: "Done." })).toEqual({ tools: ['set_reminder {"what":"x"}'], text: "Done." });
    expect(describeRun("settings", [], { tone: "direct", max_nudges_per_day: 2 }).text).toBe("tone: direct, max_nudges_per_day: 2");
    expect(describeRun("intake", null, null)).toEqual({ tools: [], text: null });
  });
});

describe("summarize", () => {
  it("adds up runs, tokens and costs per kind and in total", () => {
    const s = summarize([
      { kind: "intake", input_tokens: 100, output_tokens: 50, actual_cost_usd: "0", list_cost_usd: "0.001" },
      { kind: "intake", input_tokens: 10, output_tokens: 5, actual_cost_usd: 0, list_cost_usd: 0.002 },
      { kind: "replan", input_tokens: null, output_tokens: null, actual_cost_usd: null, list_cost_usd: null },
    ]);
    expect(s.total.runs).toBe(3);
    expect(s.total.tokens).toBe(165);
    expect(s.total.listCostUsd).toBeCloseTo(0.003, 6);
    expect(s.kinds.find((k) => k.kind === "intake")).toMatchObject({ runs: 2, tokens: 165 });
    expect(s.kinds.find((k) => k.kind === "replan")).toMatchObject({ runs: 1, tokens: 0, listCostUsd: 0 });
  });
  it("handles no runs", () => {
    expect(summarize([]).total).toEqual({ runs: 0, tokens: 0, actualCostUsd: 0, listCostUsd: 0 });
  });
});

/** Live database, throwaway users, no model calls. */
const e = process.env;
const configured = Boolean(e.SUPABASE_URL && e.SUPABASE_PUBLISHABLE_KEY && e.SUPABASE_SECRET_KEY);
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };

describe.skipIf(!configured)("runs and account (live database)", () => {
  const env = {
    SUPABASE_URL: e.SUPABASE_URL!,
    SUPABASE_PUBLISHABLE_KEY: e.SUPABASE_PUBLISHABLE_KEY!,
    SUPABASE_SECRET_KEY: e.SUPABASE_SECRET_KEY!,
    GROQ_API_KEY: "unused",
  } satisfies Bindings;
  const app = new Hono<AppEnv>().route("/api/runs", runs).route("/api/account", account);

  let admin: SupabaseClient;
  const created: string[] = [];
  let a = { id: "", token: "" };
  let b = { id: "", token: "" };

  async function makeUser() {
    const email = `ra-${crypto.randomUUID()}@example.test`;
    const password = crypto.randomUUID();
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user) throw new Error("createUser failed");
    created.push(data.user.id);
    const c = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, noSession);
    const s = await c.auth.signInWithPassword({ email, password });
    if (s.error || !s.data.session) throw new Error("signIn failed");
    return { id: data.user.id, token: s.data.session.access_token, email, password };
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

  let bLogin = { email: "", password: "" };

  beforeAll(async () => {
    admin = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, noSession);
    a = await makeUser();
    const bu = await makeUser();
    b = bu;
    bLogin = { email: bu.email, password: bu.password };
    await admin.from("profiles").insert([
      { user_id: a.id, role_type: "student", timezone: "UTC" },
      { user_id: b.id, role_type: "student", timezone: "UTC" },
    ]);
    const row = (uid: string, kind: string, i: number, o: number, list: number) => ({
      user_id: uid, kind, status: "ok", input_tokens: i, output_tokens: o, actual_cost_usd: 0, list_cost_usd: list, duration_ms: 100,
    });
    await admin.from("agent_runs").insert([row(a.id, "intake", 100, 50, 0.001), row(a.id, "praise", 10, 5, 0.0005), row(b.id, "intake", 999, 999, 0.9)]);
  });

  afterAll(async () => {
    for (const id of created) await admin?.auth.admin.deleteUser(id);
  });

  it("runs: needs a token and returns only the caller's own runs and totals", async () => {
    expect((await app.request("/api/runs", {}, env)).status).toBe(401);
    const res = await call("GET", "/api/runs", a.token);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { summary: { total: { runs: number; tokens: number } }; latest: unknown[] };
    expect(body.summary.total).toMatchObject({ runs: 2, tokens: 165 });
    expect(body.latest).toHaveLength(2);
    // Token counts, not a text search: a random ID can contain "999".
    const tokens = (body.latest as { inputTokens: number; outputTokens: number }[]).flatMap((r) => [r.inputTokens, r.outputTokens]);
    expect(tokens).not.toContain(999);
  });

  it("account: refuses without the typed confirmation and deletes nothing", async () => {
    expect((await call("DELETE", "/api/account", b.token, {})).status).toBe(400);
    expect((await call("DELETE", "/api/account", b.token, { confirm: "delete" })).status).toBe(400);
    expect((await app.request("/api/account", { method: "DELETE" }, env)).status).toBe(401);
    const still = await admin.from("profiles").select("user_id").eq("user_id", b.id);
    expect(still.data).toHaveLength(1);
  });

  it("account: deletes the caller and all their data, and no one else's", async () => {
    const res = await call("DELETE", "/api/account", b.token, { confirm: "DELETE" });
    expect(res.status).toBe(200);
    for (const t of ["profiles", "agent_runs"]) {
      const r = await admin.from(t).select("user_id").eq("user_id", b.id);
      expect(r.data, t).toHaveLength(0);
    }
    const login = await createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, noSession).auth.signInWithPassword(bLogin);
    expect(login.error).not.toBeNull();
    // user A is untouched
    const mine = await admin.from("agent_runs").select("id").eq("user_id", a.id);
    expect(mine.data).toHaveLength(2);
  });
});
