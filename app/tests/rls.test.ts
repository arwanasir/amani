import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Proves row-level security against the REAL Supabase project:
 * user B must never see or change user A's rows.
 * Needs SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY in app/.env.
 * Creates two throwaway users and deletes them afterwards (rows cascade).
 */
const url = process.env.SUPABASE_URL;
const publishable = process.env.SUPABASE_PUBLISHABLE_KEY;
const secret = process.env.SUPABASE_SECRET_KEY;
const configured = Boolean(url && publishable && secret);

const noSession = { auth: { persistSession: false, autoRefreshToken: false } };

describe.skipIf(!configured)("row-level security", () => {
  let admin: SupabaseClient;
  let anon: SupabaseClient;
  let a: SupabaseClient;
  let b: SupabaseClient;
  let aId = "";
  let bId = "";
  let taskId = "";
  const created: string[] = [];

  async function makeUser(label: string) {
    const email = `rls-${label}-${crypto.randomUUID()}@example.test`;
    const password = crypto.randomUUID();
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    if (error || !data.user) throw new Error(`createUser failed: ${error?.message}`);
    created.push(data.user.id);
    const client = createClient(url!, publishable!, noSession);
    const signIn = await client.auth.signInWithPassword({ email, password });
    if (signIn.error) throw new Error(`signIn failed: ${signIn.error.message}`);
    return { client, id: data.user.id };
  }

  beforeAll(async () => {
    admin = createClient(url!, secret!, noSession);
    anon = createClient(url!, publishable!, noSession);
    ({ client: a, id: aId } = await makeUser("a"));
    ({ client: b, id: bId } = await makeUser("b"));

    const ins = await a
      .from("tasks")
      .insert({ user_id: aId, title: "A private task", estimate_min: 30 })
      .select("id")
      .single();
    expect(ins.error).toBeNull();
    taskId = ins.data!.id;

    await a.from("profiles").insert({ user_id: aId, role_type: "student" });
    await admin.from("agent_runs").insert({ user_id: aId, kind: "test", status: "ok" });
  });

  afterAll(async () => {
    for (const id of created) await admin?.auth.admin.deleteUser(id);
  });

  it("owner can read their own task", async () => {
    const { data } = await a.from("tasks").select("id").eq("id", taskId);
    expect(data).toHaveLength(1);
  });

  it("another user sees none of it", async () => {
    const { data } = await b.from("tasks").select("id").eq("id", taskId);
    expect(data ?? []).toHaveLength(0);
    const all = await b.from("tasks").select("id");
    expect(all.data ?? []).toHaveLength(0);
  });

  it("another user cannot update or delete it", async () => {
    const upd = await b.from("tasks").update({ title: "hacked" }).eq("id", taskId).select();
    expect(upd.data ?? []).toHaveLength(0);
    const del = await b.from("tasks").delete().eq("id", taskId).select();
    expect(del.data ?? []).toHaveLength(0);

    const check = await admin.from("tasks").select("title").eq("id", taskId).single();
    expect(check.data?.title).toBe("A private task");
  });

  it("another user cannot insert a row owned by someone else", async () => {
    const { error } = await b
      .from("tasks")
      .insert({ user_id: aId, title: "planted", estimate_min: 5 });
    expect(error).not.toBeNull();
  });

  it("profiles are private too", async () => {
    const { data } = await b.from("profiles").select("user_id").eq("user_id", aId);
    expect(data ?? []).toHaveLength(0);
  });

  it("signed-out visitors get nothing", async () => {
    for (const table of ["tasks", "profiles", "plans", "agent_runs"]) {
      const { data } = await anon.from(table).select("*");
      expect(data ?? [], table).toHaveLength(0);
    }
  });

  it("agent_runs: owner reads, others do not, nobody but the server writes", async () => {
    const own = await a.from("agent_runs").select("id").eq("user_id", aId);
    expect(own.data).toHaveLength(1);

    const other = await b.from("agent_runs").select("id").eq("user_id", aId);
    expect(other.data ?? []).toHaveLength(0);

    const write = await a.from("agent_runs").insert({ user_id: aId, kind: "x", status: "ok" });
    expect(write.error).not.toBeNull();
    expect(bId).not.toBe(aId);
  });
});
