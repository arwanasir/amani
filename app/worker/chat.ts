import { normalizeDomains } from "./domains";
import { OUT_OF_SCOPE_MESSAGES } from "./safety";
import { profileInput } from "./schemas";
import type { ProfileInput } from "./schemas";
import type { ParsedTask } from "./intake";
import type { PendingReminder } from "./reminder-parse";
import { localDay } from "./time";

/**
 * The conversation engine. Pure code: no database, no model call, so every reply is
 * predictable, free of model quota, and unit-tested. The model is only used later
 * (stage B) to read free-text plans; what Amani SAYS about a change is always built here.
 *
 * The server keeps no session memory: each agent message stores the state that follows it.
 */

export type Mood = "idle" | "happy";
export const ONBOARD_STEPS = ["name", "role", "hours", "peak", "tone", "goal", "sites"] as const;
export type OnboardStep = (typeof ONBOARD_STEPS)[number];

export type Draft = {
  name?: string;
  roleType?: ProfileInput["roleType"];
  workStart?: string;
  workEnd?: string;
  peakFocus?: ProfileInput["peakFocus"];
  tone?: ProfileInput["tone"];
  dailyFocusGoalMin?: number;
};

export type ChatState = { pendingReminder?: PendingReminder } & (
  | { mode: "onboarding"; step: OnboardStep; draft: Draft }
  | { mode: "ask_name" }
  | { mode: "home"; stage: "how_are_you" | "ask_today" | "idle" }
  // Waiting for an answer about a plan: tasks already read (follow-up) or null (user asked to change a plan).
  | { mode: "refine"; original: string; tasks: ParsedTask[] | null }
);

export type AgentMessage = { text: string; chips: string[]; mood: Mood; state: ChatState; card?: unknown };

/** What the engine knows about the user when it answers. */
export type Ctx = {
  tz: string;
  tone: string;
  name: string | null;
  now: number;
};

export type TurnResult = {
  replies: AgentMessage[];
  /** Set when onboarding just finished: the route saves it through the normal profile rules. */
  saveProfile?: ProfileInput & { displayName: string };
  /** Set when an existing user just told us their name. */
  saveName?: string;
};

// ---------- Small parsers (all return null when they cannot understand) ----------

export function parseName(input: string): string | null {
  let s = input.trim().replace(/^(hi|hello|hey)[,!. ]+/i, "");
  s = s.replace(/^(i am|i'm|im|my name is|call me|it's|its|this is)\s+/i, "").trim();
  s = s.replace(/[.!]+$/, "").trim();
  if (s.length < 1 || s.length > 40) return null;
  if (!/^[\p{L}][\p{L}\p{M} '.-]*$/u.test(s)) return null;
  return s;
}

const ROLE_WORDS: [RegExp, ProfileInput["roleType"]][] = [
  [/student|pupil|university|college|school/i, "student"],
  [/teacher|lecturer|professor|instructor|tutor/i, "teacher"],
  [/freelanc|contractor|self.?employed/i, "freelancer"],
  [/owner|business|founder|entrepreneur|boss/i, "business_owner"],
  [/employee|employed|job|office|staff|worker|engineer|manager/i, "employee"],
  [/other|none of|something else/i, "other"],
];

export function parseRole(input: string): ProfileInput["roleType"] | null {
  for (const [re, role] of ROLE_WORDS) if (re.test(input)) return role;
  return null;
}

function to24h(h: number, m: number, mer: string | undefined): number | null {
  if (m > 59 || h > 24) return null;
  if (mer) {
    if (h < 1 || h > 12) return null;
    return ((h % 12) + (mer === "pm" ? 12 : 0)) * 60 + m;
  }
  if (h > 23) return null;
  return h * 60 + m;
}

const hhmm = (min: number) =>
  `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

/** "8am - 4pm", "9 to 5", "08:00-18:00" -> work start and end. */
export function parseHours(input: string): { workStart: string; workEnd: string } | null {
  const re = /(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?/gi;
  const found = [...input.matchAll(re)].slice(0, 3);
  if (found.length !== 2) return null;
  const mer = (x: string | undefined) => (x ? (x.startsWith("a") ? "am" : "pm") : undefined);
  const [a, b] = found;
  const meA = mer(a[3]);
  const meB = mer(b[3]);
  // "9 to 5": a bare end time that would be before the start is read as the afternoon.
  const start = to24h(Number(a[1]), Number(a[2] ?? 0), meA);
  let end = to24h(Number(b[1]), Number(b[2] ?? 0), meB);
  if (start === null || end === null) return null;
  if (!meB && end <= start && end + 720 > start && end + 720 <= 1440) end += 720;
  if (end <= start || end > 1439) return null;
  return { workStart: hhmm(start), workEnd: hhmm(end) };
}

export function parsePeak(input: string): ProfileInput["peakFocus"] | null {
  if (/morning|early/i.test(input)) return "morning";
  if (/afternoon|midday|noon/i.test(input)) return "afternoon";
  if (/evening|night|late/i.test(input)) return "evening";
  return null;
}

export function parseTone(input: string): ProfileInput["tone"] | null {
  if (/friend|warm|casual/i.test(input)) return "friendly";
  if (/direct|blunt|straight|short/i.test(input)) return "direct";
  if (/gentl|soft|calm|kind/i.test(input)) return "gentle";
  return null;
}

/** "2 hours", "90 min", "1.5h", or a bare number (up to 12 = hours, else minutes). */
export function parseGoal(input: string): number | null {
  const m = input.trim().toLowerCase().match(/^(\d+(?:[.,]\d+)?)\s*(h|hr|hrs|hour|hours|m|min|mins|minute|minutes)?\b/);
  if (!m) return null;
  const n = Number(m[1]!.replace(",", "."));
  if (!Number.isFinite(n)) return null;
  const unit = m[2];
  const minutes = unit ? (unit.startsWith("h") ? n * 60 : n) : n <= 12 ? n * 60 : n;
  const rounded = Math.round(minutes);
  return rounded >= 15 && rounded <= 720 ? rounded : null;
}

/** "Instagram, TikTok", "reddit.com and x.com", "none". Returns domains or null if something is not a site. */
export function parseSites(input: string): string[] | null {
  if (/^\s*(none|no|nothing|skip|no sites|nope)\s*[.!]?\s*$/i.test(input)) return [];
  const tokens = input
    .split(/[\s,;]+|\band\b/i)
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => (t.includes(".") ? t : `${t}.com`));
  if (tokens.length === 0) return null;
  const { domains, invalid } = normalizeDomains(tokens);
  if (invalid.length > 0 || domains.length === 0) return null;
  return domains.length > 30 ? null : domains;
}

// ---------- Wording (by tone) ----------

type Tone = ProfileInput["tone"];
const asTone = (t: string): Tone => (t === "direct" || t === "gentle" ? t : "friendly");

export const CRISIS = /(kill myself|suicid|end my life|want to die|self.?harm|hurt myself)/i;

export function localHour(now: number, tz: string): number {
  const h = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(now))
    .find((p) => p.type === "hour")?.value;
  return Number(h ?? 12);
}

export function dayPart(now: number, tz: string): "morning" | "afternoon" | "evening" {
  const h = localHour(now, tz);
  return h < 12 ? "morning" : h < 17 ? "afternoon" : "evening";
}

const HOW_CHIPS = ["Great", "Okay", "Tired", "Stressed"];

/** The opening message of a conversation: time-aware, uses the name and tone. `recap` is about the last day. */
export function greeting(ctx: Ctx, recap = ""): AgentMessage {
  const part = dayPart(ctx.now, ctx.tz);
  const who = ctx.name ? `, ${ctx.name}` : "";
  const tone = asTone(ctx.tone);
  const [hello, ask] =
    tone === "direct"
      ? [`${part === "morning" ? "Morning" : part === "afternoon" ? "Afternoon" : "Evening"}${who}.`, "How are you doing?"]
      : tone === "gentle"
        ? [`Good ${part}${who}.`, "Take a breath, there is no rush. How are you feeling?"]
        : [`Good ${part}${who}!`, "How are you feeling today?"];
  const text = [hello, recap, ask].filter(Boolean).join(" ");
  return { text, chips: HOW_CHIPS, mood: "idle", state: { mode: "home", stage: "how_are_you" } };
}

export function startOnboarding(): AgentMessage {
  return {
    text: "Hi, I'm Amani. I help you plan your day and protect your focus. A few quick questions first. What should I call you?",
    chips: [],
    mood: "idle",
    state: { mode: "onboarding", step: "name", draft: {} },
  };
}

export function askName(): AgentMessage {
  return {
    text: "Hi, I'm Amani. What should I call you?",
    chips: [],
    mood: "idle",
    state: { mode: "ask_name" },
  };
}

const QUESTIONS: Record<Exclude<OnboardStep, "name">, { text: (d: Draft) => string; chips: string[] }> = {
  role: {
    text: (d) => `Nice to meet you, ${d.name}. What best describes you?`,
    chips: ["Student", "Teacher", "Employee", "Business owner", "Freelancer", "Other"],
  },
  hours: {
    text: () => "What hours do you usually work or study? For example 8am to 5pm.",
    chips: ["8am - 4pm", "9am - 5pm", "8am - 6pm"],
  },
  peak: { text: () => "When do you focus best?", chips: ["Morning", "Afternoon", "Evening"] },
  tone: { text: () => "How should I talk to you?", chips: ["Friendly", "Direct", "Gentle"] },
  goal: {
    text: () => "How much focused time do you want each day?",
    chips: ["1 hour", "2 hours", "3 hours", "4 hours"],
  },
  sites: {
    text: () => "Which websites should I block while you focus? Tell me the names, or say none.",
    chips: ["Instagram, TikTok, Snapchat", "None"],
  },
};

const RETRY: Record<OnboardStep, string> = {
  name: "I didn't catch a name. Just type what I should call you, for example Sara.",
  role: "Pick one of the options, or tell me in a word, like student or freelancer.",
  hours: "I couldn't read those hours. Try something like 8am to 4pm.",
  peak: "Pick morning, afternoon or evening.",
  tone: "Pick friendly, direct or gentle.",
  goal: "I need a time between 15 minutes and 12 hours, for example 2 hours or 90 min.",
  sites: "Those don't look like websites. Try names like Instagram, TikTok or reddit.com, or say none.",
};

function onboardingReply(step: OnboardStep, draft: Draft, chipsOverride?: string[]): AgentMessage {
  if (step === "name") return startOnboarding();
  const q = QUESTIONS[step];
  return {
    text: q.text(draft),
    chips: chipsOverride ?? q.chips,
    mood: "idle",
    state: { mode: "onboarding", step, draft },
  };
}

const retry = (step: OnboardStep, draft: Draft): AgentMessage => ({
  ...onboardingReply(step, draft),
  text: RETRY[step],
});

function onboardingTurn(
  state: Extract<ChatState, { mode: "onboarding" }>,
  input: string,
  ctx: Ctx,
): TurnResult {
  const { step } = state;
  const draft: Draft = { ...state.draft };
  const next = (s: OnboardStep) => ({ replies: [onboardingReply(s, draft)] });
  const again = () => ({ replies: [retry(step, state.draft)] });

  switch (step) {
    case "name": {
      const name = parseName(input);
      if (!name) return again();
      draft.name = name;
      return next("role");
    }
    case "role": {
      const r = parseRole(input);
      if (!r) return again();
      draft.roleType = r;
      return next("hours");
    }
    case "hours": {
      const h = parseHours(input);
      if (!h) return again();
      Object.assign(draft, h);
      return next("peak");
    }
    case "peak": {
      const p = parsePeak(input);
      if (!p) return again();
      draft.peakFocus = p;
      return next("tone");
    }
    case "tone": {
      const t = parseTone(input);
      if (!t) return again();
      draft.tone = t;
      return next("goal");
    }
    case "goal": {
      const g = parseGoal(input);
      if (g === null) return again();
      draft.dailyFocusGoalMin = g;
      return next("sites");
    }
    case "sites": {
      const sites = parseSites(input);
      if (sites === null) return again();
      const candidate = {
        roleType: draft.roleType,
        timezone: ctx.tz,
        workStart: draft.workStart,
        workEnd: draft.workEnd,
        peakFocus: draft.peakFocus,
        tone: draft.tone,
        dailyFocusGoalMin: draft.dailyFocusGoalMin,
        autonomy: "ask_first",
        blockedSites: sites,
      };
      const parsed = profileInput.safeParse(candidate);
      if (!parsed.success) {
        // A bad value slipped through a step (for example an unknown time zone): start the questions over, safely.
        return {
          replies: [
            {
              ...startOnboarding(),
              text: "Something in my notes didn't add up, so let's start again. What should I call you?",
            },
          ],
        };
      }
      const name = draft.name ?? "friend";
      const tone = asTone(parsed.data.tone);
      const done =
        tone === "direct"
          ? `Done, ${name}. Tell me what's on today and I'll build the plan.`
          : tone === "gentle"
            ? `Thank you, ${name}. You're all set. When you're ready, tell me what's on today, and we'll take it one step at a time.`
            : `All set, ${name}! Tell me what's on today and I'll plan it with you.`;
      return {
        replies: [{ text: done, chips: [], mood: "happy", state: { mode: "home", stage: "ask_today" } }],
        saveProfile: { ...parsed.data, displayName: name },
      };
    }
  }
}

const HOW_REPLY: Record<string, Record<Tone, string>> = {
  great: {
    friendly: "Love to hear it! Let's use that energy.",
    direct: "Good. Let's use it.",
    gentle: "I'm glad. Let's keep the day gentle and steady.",
  },
  okay: {
    friendly: "Okay is a fine place to start.",
    direct: "Okay. Let's get going.",
    gentle: "Okay is enough. We'll go at your pace.",
  },
  tired: {
    friendly: "Thanks for telling me. We'll keep today realistic.",
    direct: "Noted. We'll keep the plan light.",
    gentle: "That's alright. We'll be kind to your energy today.",
  },
  stressed: {
    friendly: "That sounds heavy. Let's make the day smaller and clearer.",
    direct: "Understood. We'll cut the day down to what matters.",
    gentle: "I'm sorry it feels like that. Let's make today smaller and clearer together.",
  },
  other: {
    friendly: "Thanks for sharing.",
    direct: "Thanks.",
    gentle: "Thank you for telling me.",
  },
};

function homeTurn(state: Extract<ChatState, { mode: "home" }>, input: string, ctx: Ctx): TurnResult {
  const tone = asTone(ctx.tone);
  if (CRISIS.test(input)) {
    return {
      replies: [
        {
          text: OUT_OF_SCOPE_MESSAGES.mental_health_crisis,
          chips: [],
          mood: "idle",
          state: { mode: "home", stage: state.stage },
        },
      ],
    };
  }
  if (state.stage === "how_are_you") {
    const key = /great|good|happy|excited/i.test(input)
      ? "great"
      : /okay|ok|fine|alright/i.test(input)
        ? "okay"
        : /tired|exhaust|sleep/i.test(input)
          ? "tired"
          : /stress|anxious|overwhelm|busy/i.test(input)
            ? "stressed"
            : "other";
    const ask =
      tone === "direct"
        ? "What's on today?"
        : "What's on today? Tell me in your own words: tasks, deadlines, anything fixed.";
    return {
      replies: [
        {
          text: `${HOW_REPLY[key]![tone]} ${ask}`,
          chips: [],
          mood: key === "great" ? "happy" : "idle",
          state: { mode: "home", stage: "ask_today" },
        },
      ],
    };
  }
  // Free text about the day is handled by the chat route (it needs the model and the database).
  return {
    replies: [
      {
        text: "Tell me what's on today, in your own words, and I'll plan it.",
        chips: [],
        mood: "idle",
        state: { mode: "home", stage: "ask_today" },
      },
    ],
  };
}

/** One conversation turn: where we are + what the user said -> what Amani says next. */
export function nextTurn(state: ChatState, input: string, ctx: Ctx): TurnResult {
  if (state.mode === "onboarding") return onboardingTurn(state, input, ctx);
  if (state.mode === "ask_name") {
    const name = parseName(input);
    if (!name) return { replies: [{ ...askName(), text: RETRY.name }] };
    return {
      replies: [
        {
          text: `Nice to meet you, ${name}. What's on today?`,
          chips: [],
          mood: "happy",
          state: { mode: "home", stage: "ask_today" },
        },
      ],
      saveName: name,
    };
  }
  if (state.mode === "refine") return homeTurn({ mode: "home", stage: "ask_today" }, input, ctx);
  return homeTurn(state, input, ctx);
}

/**
 * What to show when the chat opens. Returns a new agent message, or null to leave the
 * conversation as it is. There is one conversation per local day, so we greet once a day.
 */
export function openingMessage(args: {
  hasProfile: boolean;
  hasName: boolean;
  last: { state: ChatState | null; createdAtMs: number } | null;
  ctx: Ctx;
}): AgentMessage | null {
  const { hasProfile, hasName, last, ctx } = args;
  const st = last?.state ?? null;
  if (!hasProfile) return st?.mode === "onboarding" ? null : startOnboarding();
  if (!hasName) return st?.mode === "ask_name" ? null : askName();
  if (st?.mode === "onboarding" || st?.mode === "ask_name") return greeting(ctx); // profile now exists
  if (!last) return greeting(ctx);
  return localDay(last.createdAtMs, ctx.tz) === localDay(ctx.now, ctx.tz) ? null : greeting(ctx);
}
