import { createClient } from "@supabase/supabase-js";
import { Hono } from "hono";
import { afterAll, describe, expect, it } from "vitest";
import { waitlist, waitlistInput } from "../worker/routes/waitlist";
import type { AppEnv, Bindings } from "../worker/types";

describe("waitlist input", () => {
  it("needs an offered price and the age confirmation, and tidies the email", () => {
    expect(waitlistInput.safeParse({ price: "5", adult: true, email: "  A@Example.TEST " }).data?.email).toBe("a@example.test");
    expect(waitlistInput.safeParse({ price: "7", adult: true }).success).toBe(false);
    expect(waitlistInput.safeParse({ price: "5", adult: false }).success).toBe(false);
    expect(waitlistInput.safeParse({ price: "5", adult: true, email: "nope" }).success).toBe(false);
  });
});

/** Live database. Needs migration 0007. Only rows with this run's addresses are created and removed. */
const e = process.env;
const configured = Boolean(e.SUPABASE_URL && e.SUPABASE_PUBLISHABLE_KEY && e.SUPABASE_SECRET_KEY);

describe.skipIf(!configured)("waitlist (live database)", () => {
  const env = { SUPABASE_URL: e.SUPABASE_URL!, SUPABASE_PUBLISHABLE_KEY: e.SUPABASE_PUBLISHABLE_KEY!, SUPABASE_SECRET_KEY: e.SUPABASE_SECRET_KEY!, GROQ_API_KEY: "unused" } satisfies Bindings;
  const app = new Hono<AppEnv>().route("/api/waitlist", waitlist);
  const email = `wl-${crypto.randomUUID()}@example.test`;
  const bot = `bot-${email}`;
  const admin = () => createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } });
  const send = (body: unknown) => app.request("/api/waitlist", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, env);
  const rows = async (address: string) => (await admin().from("waitlist").select("price").eq("email", address)).data;

  afterAll(async () => {
    await admin().from("waitlist").delete().in("email", [email, bot]);
  });

  it("stores a sign-up once per email, with no sign-in", async () => {
    expect((await send({ price: "5", adult: true, email })).status).toBe(200);
    expect((await send({ price: "10", adult: true, email })).status).toBe(200);
    expect(await rows(email)).toEqual([{ price: "5" }]);
  });

  it("stores nothing when the bot trap is filled", async () => {
    expect((await send({ price: "2", adult: true, email: bot, website: "spam" })).status).toBe(200);
    expect(await rows(bot)).toEqual([]);
  });

  it("cannot be read or written with the public key", async () => {
    const anon = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
    expect((await anon.from("waitlist").select("email")).error).not.toBeNull();
    expect((await anon.from("waitlist").insert({ price: "2" })).error).not.toBeNull();
  });
});
