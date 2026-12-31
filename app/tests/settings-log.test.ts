import { createClient } from "@supabase/supabase-js";
import { Hono } from "hono";
import { afterAll, describe, expect, it } from "vitest";
import { commitments } from "../worker/routes/commitments";
import { profile } from "../worker/routes/profile";
import type { AppEnv, Bindings } from "../worker/types";

/** Live database, one throwaway user: changes made with the Settings forms appear in the run log. */
const e = process.env;
const configured = Boolean(e.SUPABASE_URL && e.SUPABASE_PUBLISHABLE_KEY && e.SUPABASE_SECRET_KEY);
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };

describe.skipIf(!configured)("settings changes are logged (live database)", () => {
  const env = { SUPABASE_URL: e.SUPABASE_URL!, SUPABASE_PUBLISHABLE_KEY: e.SUPABASE_PUBLISHABLE_KEY!, SUPABASE_SECRET_KEY: e.SUPABASE_SECRET_KEY!, GROQ_API_KEY: "unused" } satisfies Bindings;
  const app = new Hono<AppEnv>().route("/api/profile", profile).route("/api/commitments", commitments);
  const admin = configured ? createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, noSession) : null!;
  let id = "";
  afterAll(async () => {
    if (id) await admin.auth.admin.deleteUser(id);
  });

  it("logs only the changed fields, and commitments added and removed", async () => {
    const email = `sl-${crypto.randomUUID()}@example.test`;
    const password = crypto.randomUUID();
    id = (await admin.auth.admin.createUser({ email, password, email_confirm: true })).data.user!.id;
    const s = await createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, noSession).auth.signInWithPassword({ email, password });
    const headers = { authorization: `Bearer ${s.data.session!.access_token}`, "content-type": "application/json" };
    const send = (method: string, path: string, body?: unknown) => app.request(path, { method, headers, body: body ? JSON.stringify(body) : undefined }, env);
    const form = { displayName: "Sara", roleType: "student", timezone: "UTC", workStart: "09:00", workEnd: "17:00", peakFocus: "morning", tone: "friendly", dailyFocusGoalMin: 120, autonomy: "ask_first", blockedSites: ["tiktok.com"] };
    const logged = async () => (await admin.from("agent_runs").select("output").eq("user_id", id).eq("kind", "settings").order("created_at")).data!.map((r) => r.output);

    expect((await send("PUT", "/api/profile", form)).status).toBe(200); // first save: everything is new
    expect((await send("PUT", "/api/profile", form)).status).toBe(200); // nothing changed: no row
    expect((await send("PUT", "/api/profile", { ...form, tone: "direct", workEnd: "18:00" })).status).toBe(200);
    const added = await send("POST", "/api/commitments", { title: "Lab", daysOfWeek: [1], startTime: "14:00", endTime: "15:00" });
    const { commitment } = (await added.json()) as { commitment: { id: string } };
    expect((await send("DELETE", `/api/commitments/${commitment.id}`)).status).toBe(200);

    const rows = await logged();
    expect(rows).toHaveLength(4);
    expect(rows.slice(1)).toEqual([{ tone: "direct", work_end: "18:00" }, { added: "Lab", days: [1], start: "14:00", end: "15:00" }, { removed: "Lab" }]);

    // The time zone alone, as the "Use this device's time" button does it.
    expect((await send("PUT", "/api/profile/timezone", { timezone: "Mars/Base" })).status).toBe(400);
    expect((await send("PUT", "/api/profile/timezone", { timezone: "Africa/Addis_Ababa" })).status).toBe(200);
    const saved = await admin.from("profiles").select("timezone, tone").eq("user_id", id).single();
    expect(saved.data).toEqual({ timezone: "Africa/Addis_Ababa", tone: "direct" });
    expect((await logged()).at(-1)).toEqual({ timezone: "Africa/Addis_Ababa" });
  }, 60_000);
});
