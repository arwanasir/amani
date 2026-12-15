import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadCalibration } from "../worker/calibration-db";

/** Needs migration 0002 (tasks.raw_estimate_min). Skipped automatically when it is not applied yet. */
const e = process.env;
const configured = Boolean(e.SUPABASE_URL && e.SUPABASE_SECRET_KEY);
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };

describe.skipIf(!configured)("loadCalibration (live database)", () => {
  let admin: SupabaseClient;
  let ready = false;
  const created: string[] = [];

  async function user() {
    const { data, error } = await admin.auth.admin.createUser({
      email: `cal-${crypto.randomUUID()}@example.test`,
      password: crypto.randomUUID(),
      email_confirm: true,
    });
    if (error || !data.user) throw new Error("createUser failed");
    created.push(data.user.id);
    return data.user.id;
  }

  beforeAll(async () => {
    admin = createClient(e.SUPABASE_URL!, e.SUPABASE_SECRET_KEY!, noSession);
    ready = !(await admin.from("tasks").select("raw_estimate_min").limit(1)).error;
  });
  afterAll(async () => {
    for (const id of created) await admin?.auth.admin.deleteUser(id);
  });

  it("uses finished tasks only, with raw estimates, and ignores other users", async (ctx) => {
    if (!ready) return ctx.skip();
    const a = await user();
    const b = await user();
    const rows = (uid: string, raw: number, actual: number, status = "done") => ({
      user_id: uid,
      title: "t",
      estimate_min: raw * 2, // calibrated value must NOT be what we learn from
      raw_estimate_min: raw,
      actual_min: actual,
      status,
    });
    await admin.from("tasks").insert([
      rows(a, 20, 30),
      rows(a, 20, 30),
      rows(a, 20, 30),
      rows(a, 20, 90, "scheduled"), // not finished: ignored
      rows(b, 20, 10),
      rows(b, 20, 10),
      rows(b, 20, 10),
    ]);
    const ca = await loadCalibration(admin, a);
    expect(ca).toMatchObject({ n: 3, applied: true, factor: 1.5 });
    const cb = await loadCalibration(admin, b);
    expect(cb.factor).toBe(0.6);
  });

  it("a user with no finished tasks is left alone", async (ctx) => {
    if (!ready) return ctx.skip();
    const c = await loadCalibration(admin, await user());
    expect(c).toEqual({ factor: 1, n: 0, applied: false });
  });
});
