import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forgetFact, isSensitive, listFacts, MAX_FACTS, rememberFact } from "../worker/facts";
import { facts } from "../worker/routes/facts";
import type { AppEnv, Bindings } from "../worker/types";

it("spots secrets, but not ordinary facts", () => {
  for (const s of ["my password: hunter2", "pin: 4821", "card: 4111 1111 1111 1111", "passport: EP123", "bank_account_number: 100023"]) expect(isSensitive(s)).toBe(true);
  for (const s of ["exam date: 2027-01-12", "study: electrical engineering", "likes: flashcards and pinning notes"]) expect(isSensitive(s)).toBe(false);
});

/** Live database, throwaway users. Needs migration 0006 and db/sql/0001_grants.sql run again. */
const e = process.env;
const configured = Boolean(e.SUPABASE_URL && e.SUPABASE_PUBLISHABLE_KEY && e.SUPABASE_SECRET_KEY);
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };

describe.skipIf(!configured)("facts memory (live database)", () => {
  const env = { SUPABASE_URL: e.SUPABASE_URL!, SUPABASE_PUBLISHABLE_KEY: e.SUPABASE_PUBLISHABLE_KEY!, SUPABASE_SECRET_KEY: e.SUPABASE_SECRET_KEY!, GROQ_API_KEY: "unused" } satisfies Bindings;
  const app = new Hono<AppEnv>().route("/api/facts", facts);
  let admin: SupabaseClient;
  const created: string[] = [];

  async function makeUser() {
    const email = `fa-${crypto.randomUUID()}@example.test`;
    const password = crypto.randomUUID();
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user) throw new Error("createUser failed");
    created.push(data.user.id);
    const c = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, noSession);
    const s = await c.auth.signInWithPassword({ email, password });
    if (s.error || !s.data.session) throw new Error("signIn failed");
    const token = s.data.session.access_token;
    const db = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, { ...noSession, global: { headers: { authorization: `Bearer ${token}` } } });
    return { id: data.user.id, token, db };
  }
  const request = (token: string, method: string, body?: unknown) =>
    app.request("/api/facts", { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }, env);

  beforeAll(() => {
    admin = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, noSession);
  });
  afterAll(async () => {
    for (const id of created) await admin.auth.admin.deleteUser(id);
  });

  it("saves, updates, lists and forgets; other users see nothing; deleting the account removes them", async () => {
    const a = await makeUser();
    const b = await makeUser();
    expect(await rememberFact(a.db, a.id, "Exam Date", "12 January")).toBe("saved");
    expect(await rememberFact(a.db, a.id, "exam date", "19 January")).toBe("saved");
    expect(await rememberFact(a.db, a.id, "wifi password", "abc")).toBe("sensitive");

    const listed = (await (await request(a.token, "GET")).json()) as { facts: { key: string; value: string }[] };
    expect(listed.facts.map((f) => [f.key, f.value])).toEqual([["exam date", "19 January"]]);

    expect(await listFacts(b.db, a.id)).toEqual([]);
    expect(await forgetFact(b.db, a.id, "exam date")).toBe(0);
    expect((await b.db.from("facts").insert({ user_id: a.id, key: "x", value: "y" })).error).not.toBeNull();
    expect((await request(b.token, "DELETE", { key: "exam date" })).status).toBe(404);

    expect((await request(a.token, "DELETE", { key: "exam date" })).status).toBe(200);
    expect(await listFacts(a.db, a.id)).toEqual([]);
    const { data: log } = await admin.from("agent_runs").select("kind, output").eq("user_id", a.id);
    expect(log).toEqual([{ kind: "settings", output: { forgot: "exam date" } }]);

    await rememberFact(a.db, a.id, "study", "engineering");
    await admin.auth.admin.deleteUser(a.id);
    expect((await admin.from("facts").select("key").eq("user_id", a.id)).data).toEqual([]);
  }, 60_000);

  it(`keeps at most ${MAX_FACTS} facts`, async () => {
    const u = await makeUser();
    await admin.from("facts").insert(Array.from({ length: MAX_FACTS }, (_, i) => ({ user_id: u.id, key: `k${i}`, value: "v" })));
    expect(await rememberFact(u.db, u.id, "one more", "v")).toBe("full");
    expect(await rememberFact(u.db, u.id, "k1", "changed")).toBe("saved");
  }, 60_000);
});
