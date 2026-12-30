import { sql } from "drizzle-orm";
import {
  boolean,
  date,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgPolicy,
  pgTable,
  primaryKey,
  text,
  time,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { authenticatedRole, authUsers } from "drizzle-orm/supabase";

/**
 * Amani data model.
 *
 * Access control, two layers:
 * 1. Row-level security (RLS): every table is owned by one user (user_id) and
 *    the `authenticated` role can only touch its own rows.
 * 2. The Worker must ALSO filter by user_id. A privileged database role
 *    (service role, or a direct connection) bypasses RLS.
 *
 * agent_runs is read-only for users: only the server writes it.
 */

// The signed-in user's id, as Supabase exposes it to RLS.
const currentUser = sql`(select auth.uid())`;

/** Full read/write on own rows. */
const ownRows = (table: string) => [
  pgPolicy(`${table}_own_rows`, {
    for: "all",
    to: authenticatedRole,
    using: sql`${currentUser} = user_id`,
    withCheck: sql`${currentUser} = user_id`,
  }),
];

/** Read-only on own rows. */
const ownRowsReadOnly = (table: string) => [
  pgPolicy(`${table}_own_rows_read`, {
    for: "select",
    to: authenticatedRole,
    using: sql`${currentUser} = user_id`,
  }),
];

const userId = () =>
  uuid("user_id")
    .notNull()
    .references(() => authUsers.id, { onDelete: "cascade" });

const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

// ---- Enums ----
export const autonomyEnum = pgEnum("autonomy", ["ask_first", "auto"]);
export const taskStatusEnum = pgEnum("task_status", [
  "todo",
  "scheduled",
  "done",
  "dropped",
]);
export const planStatusEnum = pgEnum("plan_status", [
  "proposed",
  "approved",
  "rejected",
  "superseded",
]);
export const blockKindEnum = pgEnum("block_kind", [
  "task",
  "break",
  "commitment",
]);
export const checkInStatusEnum = pgEnum("check_in_status", [
  "on_track",
  "behind",
  "done_early",
  "skipped",
]);
export const runStatusEnum = pgEnum("run_status", [
  "ok",
  "failed",
  "flagged",
]);

// ---- Tables ----

/** One row per user. Deleting the auth user deletes everything (cascade). */
export const profiles = pgTable(
  "profiles",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => authUsers.id, { onDelete: "cascade" }),
    displayName: text("display_name"), // what Amani calls the user
    roleType: text("role_type"), // student, teacher, employee, owner, freelancer
    timezone: text("timezone").notNull().default("UTC"),
    workStart: time("work_start").notNull().default("08:00"),
    workEnd: time("work_end").notNull().default("18:00"),
    peakFocus: text("peak_focus"), // morning, afternoon, evening
    tone: text("tone").notNull().default("friendly"),
    dailyFocusGoalMin: integer("daily_focus_goal_min").notNull().default(120),
    autonomy: autonomyEnum("autonomy").notNull().default("ask_first"),
    // Most proactive nudges Amani may send per local day (reminders you asked for do not count).
    maxNudgesPerDay: integer("max_nudges_per_day").notNull().default(4),
    // Minutes between water reminders, 0 = off. Separate from the daily maximum above.
    waterEveryMin: integer("water_every_min").notNull().default(0),
    blockedSites: text("blocked_sites").array().notNull().default(sql`'{}'`),
    // Set by "Forget everything": no daily summary is built or shown for days before this one.
    memoryFrom: date("memory_from"),
    createdAt: createdAt(),
  },
  () => [
    pgPolicy("profiles_own_row", {
      for: "all",
      to: authenticatedRole,
      using: sql`${currentUser} = user_id`,
      withCheck: sql`${currentUser} = user_id`,
    }),
  ],
).enableRLS();

export const fixedCommitments = pgTable(
  "fixed_commitments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: userId(),
    title: text("title").notNull(),
    daysOfWeek: integer("days_of_week").array().notNull(), // 0 = Sunday
    startTime: time("start_time").notNull(),
    endTime: time("end_time").notNull(),
    createdAt: createdAt(),
  },
  () => ownRows("fixed_commitments"),
).enableRLS();

export const dayInputs = pgTable(
  "day_inputs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: userId(),
    day: date("day").notNull(),
    rawText: text("raw_text").notNull(),
    createdAt: createdAt(),
  },
  () => ownRows("day_inputs"),
).enableRLS();

export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: userId(),
    dayInputId: uuid("day_input_id").references(() => dayInputs.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull(),
    estimateMin: integer("estimate_min").notNull(),
    // The estimate before calibration (null on older rows: then estimate_min is the raw one).
    rawEstimateMin: integer("raw_estimate_min"),
    actualMin: integer("actual_min"),
    deadline: timestamp("deadline", { withTimezone: true }),
    priority: integer("priority").notNull().default(2), // 1 high, 3 low
    status: taskStatusEnum("status").notNull().default("todo"),
    createdAt: createdAt(),
  },
  () => ownRows("tasks"),
).enableRLS();

export const plans = pgTable(
  "plans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: userId(),
    day: date("day").notNull(),
    status: planStatusEnum("status").notNull().default("proposed"),
    // true when the validator failed and this is a best-effort plan.
    flagged: boolean("flagged").notNull().default(false),
    explanation: text("explanation"), // what moved and why
    createdAt: createdAt(),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
  },
  () => ownRows("plans"),
).enableRLS();

export const scheduleBlocks = pgTable(
  "schedule_blocks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: userId(),
    planId: uuid("plan_id")
      .notNull()
      .references(() => plans.id, { onDelete: "cascade" }),
    taskId: uuid("task_id").references(() => tasks.id, {
      onDelete: "set null",
    }),
    kind: blockKindEnum("kind").notNull(),
    // Shown in the timeline; needed for one-off events with no task row (e.g. gym at 6pm).
    title: text("title"),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
  },
  () => ownRows("schedule_blocks"),
).enableRLS();

export const checkIns = pgTable(
  "check_ins",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: userId(),
    planId: uuid("plan_id").references(() => plans.id, {
      onDelete: "set null",
    }),
    status: checkInStatusEnum("status").notNull(),
    note: text("note"),
    createdAt: createdAt(),
  },
  () => ownRows("check_ins"),
).enableRLS();

export const focusSessions = pgTable(
  "focus_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: userId(),
    taskId: uuid("task_id").references(() => tasks.id, {
      onDelete: "set null",
    }),
    goal: text("goal"),
    plannedMin: integer("planned_min").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    actualMin: integer("actual_min"),
    // Count only. The extension never uploads browsing history.
    blockedAttempts: integer("blocked_attempts").notNull().default(0),
  },
  () => ownRows("focus_sessions"),
).enableRLS();

/**
 * The chat with Amani. Agent messages carry the conversation state after them, so the
 * server needs no session memory: the last agent message says what to ask next.
 */
export const messages = pgTable(
  "messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: userId(),
    role: text("role").notNull(), // agent | user
    text: text("text").notNull(),
    chips: jsonb("chips"), // quick replies offered with an agent message
    mood: text("mood"), // avatar: idle | happy
    state: jsonb("state"), // conversation state after this agent message
    card: jsonb("card"), // a plan card shown inside the message
    // Set only on proactive messages (nudges). One per key, so a nudge is never sent twice.
    nudgeKey: text("nudge_key"),
    readAt: timestamp("read_at", { withTimezone: true }), // nudges only: null = unread
    createdAt: createdAt(),
  },
  (t) => [
    ...ownRows("messages"),
    uniqueIndex("messages_user_nudge_key").on(t.userId, t.nudgeKey),
  ],
).enableRLS();

/** Reminders the user asked for in chat ("remind me to call mom at 5pm"). The cron delivers them. */
export const reminders = pgTable(
  "reminders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: userId(),
    text: text("text").notNull(),
    remindAt: timestamp("remind_at", { withTimezone: true }).notNull(),
    status: text("status").notNull().default("pending"), // pending | sent
    createdAt: createdAt(),
  },
  () => ownRows("reminders"),
).enableRLS();

/** Durable things Amani was told to remember ("exam_date": "12 January"). The user sees and deletes them in Settings. */
export const facts = pgTable(
  "facts",
  {
    userId: userId(),
    key: text("key").notNull(),
    value: text("value").notNull(),
    category: text("category").notNull().default("preference"), // person, routine, preference, goal
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] }), ...ownRows("facts")],
).enableRLS();

/**
 * One short summary per past local day, built by code from the logged data. A deleted day stays as an
 * empty row with hidden = true, so it is never built again.
 */
export const dailySummaries = pgTable(
  "daily_summaries",
  {
    userId: userId(),
    day: date("day").notNull(),
    summary: text("summary").notNull().default(""),
    highlights: text("highlights").array().notNull().default(sql`'{}'`),
    openLoops: text("open_loops").array().notNull().default(sql`'{}'`),
    hidden: boolean("hidden").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.day] }), ...ownRows("daily_summaries")],
).enableRLS();

/** Log of every agent action. Users read it; only the server writes it. */
export const agentRuns = pgTable(
  "agent_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: userId(),
    kind: text("kind").notNull(), // intake, schedule, replan, praise, ...
    status: runStatusEnum("status").notNull(),
    input: jsonb("input"),
    toolCalls: jsonb("tool_calls"),
    output: jsonb("output"),
    error: text("error"),
    model: text("model"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    // Cost actually paid (0 on a free tier) and cost at normal list prices.
    actualCostUsd: numeric("actual_cost_usd", { precision: 12, scale: 6 }),
    listCostUsd: numeric("list_cost_usd", { precision: 12, scale: 6 }),
    durationMs: integer("duration_ms"),
    createdAt: createdAt(),
  },
  () => ownRowsReadOnly("agent_runs"),
).enableRLS();

/**
 * Public waitlist sign-ups. Not tied to an account. RLS is on with no policy and the
 * migration revokes all access, so only the server (secret key) reads or writes it.
 */
export const waitlist = pgTable("waitlist", {
  id: uuid("id").primaryKey().defaultRandom(),
  price: text("price").notNull(), // free, 2, 5, 10 (USD a month)
  email: text("email").unique(), // optional
  createdAt: createdAt(),
}).enableRLS();
