import { CRISIS, parseGoal, parseHours, parseName, parseTone } from "./chat";

/**
 * Plain-rule reading of short commands typed into the chat. No model is involved, so these cost
 * nothing and can never be "hallucinated". Anything that is not clearly one of these returns null
 * and goes on to the normal day-planning turn. Every rule is anchored so a long description of a
 * day is never mistaken for a command.
 */

export type Intent =
  | { kind: "checkin"; status: "behind" | "on_track" | "done_early"; notStarted?: boolean }
  | { kind: "finished"; what: string }
  | { kind: "start_focus"; minutes?: number; goal?: string }
  | { kind: "summary" }
  | { kind: "show_plan" }
  | { kind: "set_goal"; minutes: number }
  | { kind: "set_nudges"; max: number }
  | { kind: "set_tone"; tone: "friendly" | "direct" | "gentle" }
  | { kind: "set_hours"; workStart: string; workEnd: string }
  | { kind: "set_name"; name: string }
  | { kind: "set_autonomy"; autonomy: "ask_first" | "auto" }
  | { kind: "commitment"; title: string; daysOfWeek: number[]; startTime: string; endTime: string }
  | { kind: "commitment_unclear" };

const clean = (t: string) => t.trim().replace(/[.!?\s]+$/g, "").replace(/\s+/g, " ");

const DAY_INDEX: Record<string, number> = {
  sunday: 0, sun: 0, monday: 1, mon: 1, tuesday: 2, tue: 2, tues: 2, wednesday: 3, wed: 3,
  thursday: 4, thu: 4, thur: 4, thurs: 4, friday: 5, fri: 5, saturday: 6, sat: 6,
};

/** "monday and wednesday", "weekdays", "weekends", "day"/"daily". Returns null if unreadable. */
export function parseDays(text: string): number[] | null {
  const t = text.toLowerCase();
  if (/\b(day|daily|everyday)\b/.test(t) && !/\b(mon|tue|wed|thu|fri|sat|sun)/.test(t)) return [0, 1, 2, 3, 4, 5, 6];
  if (/\bweekdays?\b/.test(t)) return [1, 2, 3, 4, 5];
  if (/\bweekends?\b/.test(t)) return [0, 6];
  const found = new Set<number>();
  for (const w of t.match(/[a-z]+/g) ?? []) if (w in DAY_INDEX) found.add(DAY_INDEX[w]!);
  return found.size > 0 ? [...found].sort() : null;
}


const LEAD = "(?:(?:please|can you|could you|let'?s|i want to|i wanna|help me) )?";
const UNIT = "(m|min|mins|minute|minutes|h|hr|hrs|hour|hours)";
const TAIL = "(?: (?:on|to) (.{1,100}?))?(?: (?:now|please))?";
/** "focus for 25 minutes (on the report)" and "start a 25 minute focus session". */
const FOCUS_FOR = new RegExp(`^${LEAD}(?:(?:start|begin) )?(?:a )?focus(?: session| mode| timer)?(?: now)? (?:for|of) (\\d{1,3}|an|one) ?${UNIT}${TAIL}$`, "i");
const FOCUS_LONG = new RegExp(`^${LEAD}(?:(?:start|begin) )?(?:a |an )?(\\d{1,3}|one)[ -]?${UNIT}[ -]focus(?: session| timer| block)?${TAIL}$`, "i");

export function parseIntent(raw: string): Intent | null {
  if (CRISIS.test(raw)) return null;
  const text = clean(raw);
  if (text.length === 0 || text.length > 200) return null;
  const t = text.toLowerCase();

  // Check-ins (also the chips on nudges).
  // Only when it is about everything: "I haven't started the lab report" is one task, not all.
  if (/^(i'?m behind,? (and )?)?(i )?(haven'?t|have not|didn'?t|did not) (even )?(start|started|done|do)( (on )?(anything|a thing))?( yet)?$/.test(t)) {
    return { kind: "checkin", status: "behind", notStarted: true };
  }
  if (/^(i'?m|im|i am) (a bit |a little |somewhat |really |quite )?(behind|late)( on (my )?(plan|schedule|day|things))?$/.test(t) || /^(running|i'?m running|i am running) (a bit |a little )?(behind|late)$/.test(t) || /^behind$/.test(t)) {
    return { kind: "checkin", status: "behind" };
  }
  if (/^(all good|all is good|on track|i'?m on track|im on track|going well|going good|it'?s going well|doing fine|i'?m fine|all fine)$/.test(t)) {
    return { kind: "checkin", status: "on_track" };
  }
  if (/^(i |i'?ve |ive )?(finished|done|completed) (everything |it all |all )?early$/.test(t) || /^(finished|done) early$/.test(t)) {
    return { kind: "checkin", status: "done_early" };
  }
  const fin = t.match(/^(?:i(?:'ve| have)? )?(?:finished|completed|done with|done|did) (?:the |my )?(.{2,80})$/);
  if (fin && !/early$/.test(t) && !/^(it|that|this|everything|all)$/.test(fin[1]!.trim())) {
    return { kind: "finished", what: fin[1]!.trim() };
  }

  const timed = text.match(FOCUS_FOR) ?? text.match(FOCUS_LONG);
  if (timed) {
    const n = /^\d+$/.test(timed[1]!) ? Number(timed[1]) : 1;
    const minutes = timed[2]!.toLowerCase().startsWith("h") ? n * 60 : n;
    const goal = timed[3]?.trim();
    return { kind: "start_focus", minutes, ...(goal ? { goal } : {}) };
  }

  if (/^(start|begin|open|go to|take me to)( a| my| the)? (focus|focus session|focus room|focus mode)( now)?$/.test(t) || /^let'?s focus$/.test(t) || /^i want to focus$/.test(t)) {
    return { kind: "start_focus" };
  }
  if (/^(how did i do|how did my day go|how was my day|how'?s my day going|summary|day summary|end of day summary|wrap up my day|how am i doing)( today)?$/.test(t)) {
    return { kind: "summary" };
  }
  if (/^(show|what'?s|whats|what is|open|see)( me)?( my| the)? (plan|schedule)( for today| today)?$/.test(t)) {
    return { kind: "show_plan" };
  }

  // Settings changes need an explicit verb and a recognizable value.
  const verb = /^(?:please )?(?:set|change|make|update|use|switch)(?: to)?\s+/;
  if (verb.test(t)) {
    const rest = t.replace(verb, "");
    if (/^(?:my )?(?:daily )?(?:focus )?goal\b/.test(rest)) {
      const v = rest.replace(/^(?:my )?(?:daily )?(?:focus )?goal\s*(?:to|is|=|at)?\s*/, "");
      const minutes = parseGoal(v);
      if (minutes !== null) return { kind: "set_goal", minutes };
    }
    const nm = rest.match(/^(?:my )?(?:max(?:imum)?|most)(?: number of)? nudges(?: per day| a day)?\s*(?:to|=|at)?\s*(\d{1,2})$/) ?? rest.match(/^nudges(?: per day| a day)? to (\d{1,2})$/);
    if (nm) {
      const max = Number(nm[1]);
      if (max >= 0 && max <= 12) return { kind: "set_nudges", max };
    }
    if (/^(?:my )?(?:work(?:ing)? hours|hours)\b/.test(rest)) {
      const h = parseHours(rest.replace(/^(?:my )?(?:work(?:ing)? )?hours\s*(?:to|=|are|at)?\s*/, ""));
      if (h) return { kind: "set_hours", ...h };
    }
    if (/^(?:my )?tone\b/.test(rest) || /^(?:your )?tone\b/.test(rest)) {
      const tone = parseTone(rest.replace(/^(?:my |your )?tone\s*(?:to|=|is)?\s*/, ""));
      if (tone) return { kind: "set_tone", tone };
    }
    if (/^(?:to )?auto(?:matic)? mode$/.test(rest) || /^autonomy to auto$/.test(rest)) return { kind: "set_autonomy", autonomy: "auto" };
    if (/^(?:to )?ask[- ]first(?: mode)?$/.test(rest) || /^autonomy to ask[- ]first$/.test(rest)) return { kind: "set_autonomy", autonomy: "ask_first" };
  }
  if (/^(turn off|stop|disable|no more) nudges$/.test(t) || /^(turn|switch) nudges off$/.test(t)) return { kind: "set_nudges", max: 0 };
  if (/^(ask me first|always ask me first|ask me before (changing|applying) (anything|my plan))$/.test(t)) return { kind: "set_autonomy", autonomy: "ask_first" };
  const callMe = t.match(/^call me (.{1,40})$/);
  if (callMe) {
    const name = parseName(text.replace(/^call me\s+/i, ""));
    if (name) return { kind: "set_name", name };
  }

  // Recurring commitment: "add <title> every <days> <start> to <end>".
  const rec = t.match(/^(?:add|put|block)\s+(.{1,80}?)\s+(?:every|each)\s+(.+)$/);
  if (rec) {
    const title = text.slice(text.toLowerCase().indexOf(rec[1]!), text.toLowerCase().indexOf(rec[1]!) + rec[1]!.length).replace(/^(a|an|the)\s+/i, "").trim();
    const days = parseDays(rec[2]!);
    const hours = parseHours(rec[2]!.replace(/[a-z]+day|weekdays?|weekends?|daily|\bday\b|\bmon\b|\btue\b|\bwed\b|\bthu\b|\bfri\b|\bsat\b|\bsun\b/gi, " ").replace(/\b(and|from|at)\b/gi, " "));
    if (title && days && hours) {
      return { kind: "commitment", title, daysOfWeek: days, startTime: hours.workStart, endTime: hours.workEnd };
    }
    return { kind: "commitment_unclear" };
  }
  return null;
}

/** Whether an open task's title matches what the user said they finished (all words present). */
export function matchTasks<T extends { title: string }>(open: T[], what: string): T[] {
  const words = what.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, " ").split(/\s+/).filter((w) => w.length > 1 && !["the", "my", "a", "an", "of", "to"].includes(w));
  if (words.length === 0) return [];
  return open.filter((t) => {
    const title = t.title.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, " ");
    return words.every((w) => title.includes(w));
  });
}

