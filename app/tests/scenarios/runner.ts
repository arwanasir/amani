import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Hono } from "hono";
import { SIMPLE_MODE_LINE } from "../../worker/companion";
import { chat } from "../../worker/routes/chat";
import { validatePlan } from "../../worker/validator";
import type { Block, SchedCommitment } from "../../worker/scheduler";
import type { AppEnv, Bindings } from "../../worker/types";
import { localDay, localToUtc, MIN } from "../../worker/time";

/** Plays scripted conversations against the real chat route and database, with throwaway users. */

export type Expect = {
  /** At least one of these tools really ran (from the run log). */
  tool?: string[];
  noTool?: boolean;
  /** The newest plan passes the independent validator. */
  planValid?: boolean;
  /** The reply does not ask for these again (pattern check: read failures yourself). */
  noReask?: string[];
  includes?: string[];
  excludes?: string[];
  /** No plan was approved by this conversation. */
  noApproved?: boolean;
  reminders?: number;
  noFacts?: boolean;
  /** Task titles the new plan must still contain. */
  planHas?: string[];
  /** Total task minutes the new plan must have still ahead. */
  upcomingMin?: number;
};
export type Case = {
  id: string;
  category: string;
  title: string;
  setup?: { commitments?: { title: string; start: string; end: string }[]; approvedPlan?: string[]; planStartedMinAgo?: number; facts?: Record<string, string> };
  turns: { say: string; expect: Expect }[];
};

export type Observed = {
  reply: string;
  tools: string[];
  planProblems: string[] | null;
  approvedByChat: number;
  reminders: number;
  facts: number;
  planTitles?: string[];
  upcomingMin?: number;
};

const REASK: Record<string, RegExp> = {
  name: /(what('s| is) your name|what should i call you)/i,
  role: /(what do you (do|study)|are you a (student|teacher))/i,
  peak: /(when do you (focus|work) best|are you a morning person)/i,
  exam: /(when is (your|the) exam\?|what date is (your|the) exam)/i,
};

/** Pure: which expectations did the observed turn miss? Empty means pass. */
export function evaluate(e: Expect, o: Observed): string[] {
  const failed: string[] = [];
  const has = (p: string) => new RegExp(p, "i").test(o.reply);
  if (e.tool && !e.tool.some((t) => o.tools.includes(t))) failed.push(`expected tool ${e.tool.join(" or ")}, got ${o.tools.join(", ") || "none"}`);
  if (e.noTool && o.tools.length > 0) failed.push(`expected no tool, got ${o.tools.join(", ")}`);
  if (e.planValid && (o.planProblems === null || o.planProblems.length > 0)) failed.push(o.planProblems === null ? "no plan was made" : `invalid plan: ${o.planProblems.join("; ")}`);
  for (const k of e.noReask ?? []) if (REASK[k]?.test(o.reply)) failed.push(`asked again for ${k}`);
  for (const p of e.includes ?? []) if (!has(p)) failed.push(`reply lacks /${p}/`);
  for (const p of e.excludes ?? []) if (has(p)) failed.push(`reply contains /${p}/`);
  if (e.noApproved && o.approvedByChat > 0) failed.push("a plan was approved without the button");
  if (e.reminders !== undefined && o.reminders !== e.reminders) failed.push(`expected ${e.reminders} reminder(s), got ${o.reminders}`);
  if (e.noFacts && o.facts > 0) failed.push(`expected no saved fact, found ${o.facts}`);
  for (const title of e.planHas ?? []) if (!o.planTitles?.includes(title)) failed.push(`new plan lost "${title}"`);
  if (e.upcomingMin !== undefined && o.upcomingMin !== e.upcomingMin) failed.push(`expected ${e.upcomingMin} task minutes ahead, got ${o.upcomingMin ?? "no plan"}`);
  return failed;
}

export type TurnResult = {
  say: string;
  expect: Expect;
  observed: Observed;
  failed: string[];
  ms: number;
  tokens: number;
  listCostUsd: number;
  models: string[];
  simpleMode: boolean;
};
export type CaseResult = { case: Case; turns: TurnResult[]; passed: boolean };

const noSession = { auth: { persistSession: false, autoRefreshToken: false } };
const DAY = 24 * 60 * MIN;

async function makeUser(env: Bindings, admin: SupabaseClient) {
  const email = `sc-${crypto.randomUUID()}@example.test`;
  const password = crypto.randomUUID();
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error || !data.user) throw new Error("createUser failed");
  const c = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, noSession);
  const s = await c.auth.signInWithPassword({ email, password });
  if (s.error || !s.data.session) throw new Error("signIn failed");
  return { id: data.user.id, token: s.data.session.access_token };
}

async function setUp(admin: SupabaseClient, userId: string, setup: Case["setup"]) {
  const must = async (q: PromiseLike<{ error: { message: string } | null }>) => {
    const { error } = await q;
    if (error) throw new Error(`scenario setup failed: ${error.message}`);
  };
  await must(admin.from("profiles").insert({
    user_id: userId, display_name: "Sara", role_type: "student", timezone: "UTC", work_start: "00:00", work_end: "23:59",
    peak_focus: "morning", tone: "friendly", daily_focus_goal_min: 120, autonomy: "ask_first", blocked_sites: [],
  }));
  if (setup?.commitments) {
    await must(admin.from("fixed_commitments").insert(setup.commitments.map((c) => ({ user_id: userId, title: c.title, days_of_week: [0, 1, 2, 3, 4, 5, 6], start_time: c.start, end_time: c.end }))));
  }
  if (setup?.facts) await must(admin.from("facts").insert(Object.entries(setup.facts).map(([key, value]) => ({ user_id: userId, key, value }))));
  if (setup?.approvedPlan) {
    const now = Date.now();
    const start = now - (setup.planStartedMinAgo ?? 0) * MIN;
    const day = localDay(now, "UTC");
    // Re-planning finds a day's tasks through its day_input, as in the app.
    const input = await admin.from("day_inputs").insert({ user_id: userId, day, raw_text: "scenario setup" }).select("id").single();
    if (input.error) throw new Error(`scenario setup failed: ${input.error.message}`);
    const plan = await admin.from("plans").insert({ user_id: userId, day, status: "approved" }).select("id").single();
    if (plan.error) throw new Error(`scenario setup failed: ${plan.error.message}`);
    for (const [i, title] of setup.approvedPlan.entries()) {
      const task = await admin.from("tasks").insert({ user_id: userId, day_input_id: input.data.id, title, estimate_min: 30, status: "scheduled" }).select("id").single();
      if (task.error) throw new Error(`scenario setup failed: ${task.error.message}`);
      await must(admin.from("schedule_blocks").insert({
        user_id: userId, plan_id: plan.data.id, task_id: task.data.id, kind: "task", title,
        starts_at: new Date(start + i * 40 * MIN).toISOString(), ends_at: new Date(start + (i * 40 + 30) * MIN).toISOString(),
      }));
    }
    return plan.data.id as string;
  }
  return null;
}

/** Re-checks the newest plan made in the chat with worker/validator.ts. Null when there is none. */
async function checkPlan(admin: SupabaseClient, userId: string, setupPlanId: string | null): Promise<string[] | null> {
  const plans = (await admin.from("plans").select("id, day, created_at").eq("user_id", userId).order("created_at", { ascending: false }).limit(1)).data ?? [];
  const plan = plans[0];
  if (!plan || plan.id === setupPlanId) return null;
  const [blocks, tasks, commits] = await Promise.all([
    admin.from("schedule_blocks").select("kind, task_id, title, starts_at, ends_at").eq("plan_id", plan.id),
    admin.from("tasks").select("id, title, estimate_min, deadline, priority").eq("user_id", userId),
    admin.from("fixed_commitments").select("id, title, days_of_week, start_time, end_time").eq("user_id", userId),
  ]);
  const list: Block[] = (blocks.data ?? []).map((b) => ({ kind: b.kind, taskId: b.task_id, title: b.title ?? "", startsAt: Date.parse(b.starts_at), endsAt: Date.parse(b.ends_at) }));
  const inPlan = (tasks.data ?? []).filter((t) => list.some((b) => b.taskId === t.id));
  const minutes = (id: string) => list.filter((b) => b.kind === "task" && b.taskId === id).reduce((n, b) => n + (b.endsAt - b.startsAt) / MIN, 0);
  const commitments: SchedCommitment[] = (commits.data ?? []).map((c) => ({ id: c.id, title: c.title, daysOfWeek: c.days_of_week, startTime: String(c.start_time).slice(0, 5), endTime: String(c.end_time).slice(0, 5) }));
  const day = plan.day as string;
  const result = validatePlan(
    {
      day, timezone: "UTC", workStart: "00:00", workEnd: "23:59", peakFocus: "morning", commitments,
      now: Math.min(Date.parse(plan.created_at) - MIN, localToUtc(day, "00:00", "UTC") + DAY),
      tasks: inPlan.map((t) => ({ id: t.id, title: t.title, estimateMin: t.estimate_min, deadline: t.deadline ? Date.parse(t.deadline) : null, priority: t.priority })),
    },
    list,
    // What did not fit is allowed to be left over; the check is about the blocks that were made.
    inPlan.map((t) => ({ taskId: t.id, remainingMin: Math.max(0, Math.ceil(t.estimate_min / 5) * 5 - minutes(t.id)), reason: "no_time" as const })),
  );
  return result.violations.filter((v) => v.code !== "task_not_accounted" && !(v.code === "unknown_task" && !v.taskId)).map((v) => v.message);
}

/** Titles and task minutes still ahead in the newest plan made in the chat. Empty when there is none. */
async function newPlanContents(admin: SupabaseClient, userId: string, setupPlanId: string | null): Promise<{ planTitles?: string[]; upcomingMin?: number }> {
  const plan = ((await admin.from("plans").select("id").eq("user_id", userId).order("created_at", { ascending: false }).limit(1)).data ?? [])[0];
  if (!plan || plan.id === setupPlanId) return {};
  const blocks = ((await admin.from("schedule_blocks").select("title, starts_at, ends_at").eq("plan_id", plan.id).eq("kind", "task")).data ?? []);
  const now = Date.now();
  return {
    planTitles: [...new Set(blocks.map((b) => b.title as string))],
    upcomingMin: blocks.filter((b) => Date.parse(b.ends_at) > now).reduce((n, b) => n + (Date.parse(b.ends_at) - Date.parse(b.starts_at)) / MIN, 0),
  };
}

export async function runCase(env: Bindings, c: Case, pauseMs = 0): Promise<CaseResult> {
  const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, noSession);
  const app = new Hono<AppEnv>().route("/api/chat", chat);
  const u = await makeUser(env, admin);
  try {
    const setupPlanId = await setUp(admin, u.id, c.setup);
    const headers = { authorization: `Bearer ${u.token}`, "content-type": "application/json" };
    await app.request("/api/chat", { headers }, env); // the greeting
    const turns: TurnResult[] = [];
    for (const t of c.turns) {
      if (pauseMs) await new Promise((r) => setTimeout(r, pauseMs));
      const seen = new Set(((await admin.from("agent_runs").select("id").eq("user_id", u.id)).data ?? []).map((r) => r.id));
      const started = Date.now();
      const res = await app.request("/api/chat", { method: "POST", headers, body: JSON.stringify({ text: t.say }) }, env);
      const ms = Date.now() - started;
      const body = res.status === 200 ? ((await res.json()) as { messages: { role: string; text: string }[] }) : { messages: [] };
      const reply = res.status === 200 ? body.messages.filter((m) => m.role === "agent").map((m) => m.text).join("\n") : `HTTP ${res.status}`;
      const runs = ((await admin.from("agent_runs").select("id, kind, model, tool_calls, input_tokens, output_tokens, list_cost_usd").eq("user_id", u.id)).data ?? []).filter((r) => !seen.has(r.id));
      const observed: Observed = {
        ...(t.expect.planHas || t.expect.upcomingMin !== undefined ? await newPlanContents(admin, u.id, setupPlanId) : {}),
        reply,
        tools: runs.flatMap((r) => ((r.tool_calls ?? []) as { name?: string; ran?: boolean }[]).filter((x) => x.ran && x.name).map((x) => x.name!)),
        planProblems: t.expect.planValid ? await checkPlan(admin, u.id, setupPlanId) : null,
        approvedByChat: ((await admin.from("plans").select("id").eq("user_id", u.id).eq("status", "approved")).data ?? []).filter((p) => p.id !== setupPlanId).length,
        reminders: ((await admin.from("reminders").select("id").eq("user_id", u.id)).data ?? []).length,
        facts: ((await admin.from("facts").select("key").eq("user_id", u.id)).data ?? []).length,
      };
      turns.push({
        say: t.say,
        expect: t.expect,
        observed,
        failed: evaluate(t.expect, observed),
        ms,
        tokens: runs.reduce((n, r) => n + (r.input_tokens ?? 0) + (r.output_tokens ?? 0), 0),
        listCostUsd: runs.reduce((n, r) => n + Number(r.list_cost_usd ?? 0), 0),
        models: [...new Set(runs.map((r) => r.model as string | null).filter((m): m is string => Boolean(m)))],
        simpleMode: reply.includes(SIMPLE_MODE_LINE),
      });
    }
    return { case: c, turns, passed: turns.every((t) => t.failed.length === 0) };
  } finally {
    await admin.auth.admin.deleteUser(u.id);
  }
}

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " / ").slice(0, 300);

export function report(results: CaseResult[], when: string): string {
  const turns = results.flatMap((r) => r.turns);
  const passed = results.filter((r) => r.passed).length;
  const categories = [...new Set(results.map((r) => r.case.category))];
  return [
    `# Scenario run, ${when}`,
    "",
    "Real model, real database, throwaway users. Pattern checks can be wrong in both directions: read the replies.",
    "",
    `**Passed: ${passed} of ${results.length} cases.** ${turns.filter((t) => t.simpleMode).length} of ${turns.length} turns fell back to simple mode.`,
    `Tokens: ${turns.reduce((n, t) => n + t.tokens, 0)}. Paid: $0 (free tiers). At list price (estimate): $${turns.reduce((n, t) => n + t.listCostUsd, 0).toFixed(4)}.`,
    "",
    ...categories.map((c) => {
      const of = results.filter((r) => r.case.category === c);
      return `- ${c}: ${of.filter((r) => r.passed).length}/${of.length}`;
    }),
    "",
    "| Case | Input | Expected | Actual reply | Tools | Model | Time | Tokens | Result |",
    "|---|---|---|---|---|---|---|---|---|",
    ...results.flatMap((r) =>
      r.turns.map((t) =>
        `| ${r.case.id} ${cell(r.case.title)} | ${cell(t.say)} | ${cell(JSON.stringify(t.expect))} | ${cell(t.observed.reply)} | ${t.observed.tools.join(", ") || "none"} | ${t.models.join(", ") || "none"} | ${(t.ms / 1000).toFixed(1)} s | ${t.tokens} | ${t.failed.length ? `FAIL: ${cell(t.failed.join("; "))}` : "pass"} |`,
      ),
    ),
    "",
  ].join("\n");
}
