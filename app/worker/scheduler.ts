import { dayOfWeek, HOUR, localToUtc, MIN, roundDown, roundUp } from "./time";

/**
 * Deterministic day scheduler. No model, no network, no randomness:
 * the same input always gives the same plan.
 *
 * Method: lay tasks out in time order through the free slots of the work day
 * (work window minus fixed commitments), starting no earlier than "now".
 *  1. Tasks due within 24 h come first, earliest deadline first.
 *  2. The rest follow by priority. Before the peak-focus window starts, lower
 *     priority tasks fill the time so priority-1 work lands in the peak window.
 *  3. A task is split into blocks of at most `maxBlockMin`; a break of
 *     `breakMin` separates any two task blocks that would touch.
 *  4. Anything that does not fit is returned in `unscheduled` with a reason.
 *     Nothing is ever dropped silently.
 */

export type Priority = 1 | 2 | 3; // 1 = high
export type PeakFocus = "morning" | "afternoon" | "evening";

export type SchedTask = {
  id: string;
  title: string;
  estimateMin: number;
  /** UTC ms, or null when there is no deadline. */
  deadline: number | null;
  priority: Priority;
};

export type SchedCommitment = {
  id: string;
  title: string;
  /** 0 = Sunday ... 6 = Saturday */
  daysOfWeek: number[];
  startTime: string; // local "HH:MM"
  endTime: string;
};

export const DEFAULTS = {
  maxBlockMin: 90,
  breakMin: 10,
  minChunkMin: 15,
  stepMin: 5,
  urgentHours: 24,
} as const;
export type Options = { [K in keyof typeof DEFAULTS]: number };

export type ScheduleInput = {
  /** Local calendar day being planned, "YYYY-MM-DD". */
  day: string;
  timezone: string;
  workStart: string; // local "HH:MM"
  workEnd: string;
  peakFocus: PeakFocus;
  tasks: SchedTask[];
  commitments: SchedCommitment[];
  /** Extra fixed blocks that already have exact times (UTC ms): used when re-planning, so one-off events survive. */
  fixed?: { id: string; title: string; start: number; end: number }[];
  /** Current time, UTC ms. Nothing is scheduled before it. */
  now: number;
  options?: Partial<Options>;
};

export type Block = {
  kind: "task" | "break" | "commitment";
  taskId: string | null;
  title: string;
  startsAt: number;
  endsAt: number;
};

export type Unscheduled = {
  taskId: string;
  remainingMin: number;
  reason: "no_time" | "deadline";
};

export type ScheduleResult = {
  blocks: Block[];
  unscheduled: Unscheduled[];
  /** True when a task due within 24 h could not be fully scheduled: the user must decide. */
  flagged: boolean;
};

type Interval = { start: number; end: number };

export const resolveOptions = (i: Pick<ScheduleInput, "options">): Options => ({
  ...DEFAULTS,
  ...i.options,
});

/** Estimates are rounded up to the time grid so every block lands on it. */
export function normalizedEstimate(min: number, stepMin: number): number {
  if (!Number.isFinite(min) || min <= 0) {
    throw new RangeError(`estimateMin must be a positive number, got ${min}`);
  }
  return Math.ceil(min / stepMin) * stepMin;
}

export const isDueSoon = (t: SchedTask, now: number, urgentHours: number) =>
  t.deadline !== null && t.deadline <= now + urgentHours * HOUR;

/** The raw work window for the day (not adjusted for "now"). */
export function dayWindow(i: ScheduleInput): Interval {
  return {
    start: localToUtc(i.day, i.workStart, i.timezone),
    end: localToUtc(i.day, i.workEnd, i.timezone),
  };
}

/** Fixed commitments that happen on this day, as UTC intervals. */
export function commitmentIntervals(
  i: ScheduleInput,
): (Interval & { id: string; title: string })[] {
  const dow = dayOfWeek(i.day);
  return i.commitments
    .filter((c) => c.daysOfWeek.includes(dow))
    .map((c) => ({
      id: c.id,
      title: c.title,
      start: localToUtc(i.day, c.startTime, i.timezone),
      end: localToUtc(i.day, c.endTime, i.timezone),
    }))
    .concat(i.fixed ?? [])
    .filter((c) => c.end > c.start);
}

function freeSlots(start: number, end: number, busy: Interval[], step: number) {
  const sorted = [...busy].sort((a, b) => a.start - b.start);
  const raw: Interval[] = [];
  let cur = start;
  for (const b of sorted) {
    if (b.start > cur) raw.push({ start: cur, end: Math.min(b.start, end) });
    cur = Math.max(cur, b.end);
    if (cur >= end) break;
  }
  if (cur < end) raw.push({ start: cur, end });
  return raw
    .map((s) => ({ start: roundUp(s.start, step), end: roundDown(s.end, step) }))
    .filter((s) => s.end > s.start);
}

const idCmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Earliest deadline first (no deadline last), then priority, then id. */
const byDeadline = (a: SchedTask, b: SchedTask) =>
  (a.deadline ?? Number.MAX_SAFE_INTEGER) - (b.deadline ?? Number.MAX_SAFE_INTEGER) ||
  a.priority - b.priority ||
  idCmp(a.id, b.id);

const byPriority = (a: SchedTask, b: SchedTask) =>
  a.priority - b.priority || byDeadline(a, b);

export function schedule(input: ScheduleInput): ScheduleResult {
  const o = resolveOptions(input);
  const step = o.stepMin * MIN;
  const maxBlock = o.maxBlockMin * MIN;
  const breakMs = o.breakMin * MIN;
  const minChunk = o.minChunkMin * MIN;

  const ids = new Set<string>();
  for (const t of input.tasks) {
    if (ids.has(t.id)) throw new RangeError(`Duplicate task id: ${t.id}`);
    ids.add(t.id);
  }

  const win = dayWindow(input);
  const commits = commitmentIntervals(input);
  const blocks: Block[] = commits
    .filter((c) => c.end > win.start && c.start < win.end)
    .map((c) => ({
      kind: "commitment" as const,
      taskId: null,
      title: c.title,
      startsAt: c.start,
      endsAt: c.end,
    }));

  const from = Math.max(win.start, roundUp(input.now, step));
  const slots = from < win.end ? freeSlots(from, win.end, commits, step) : [];

  const peakStart =
    input.peakFocus === "afternoon"
      ? localToUtc(input.day, "12:00", input.timezone)
      : input.peakFocus === "evening"
        ? localToUtc(input.day, "17:00", input.timezone)
        : win.start;

  const remaining = new Map<string, number>();
  for (const t of input.tasks) {
    remaining.set(t.id, normalizedEstimate(t.estimateMin, o.stepMin) * MIN);
  }

  const soon = input.tasks
    .filter((t) => isDueSoon(t, input.now, o.urgentHours))
    .sort(byDeadline);
  let flexible = input.tasks.filter((t) => !isDueSoon(t, input.now, o.urgentHours));

  let slotIdx = 0;
  let cursor = slots[0]?.start ?? win.end;
  let lastTaskEnd: number | null = null;
  const unscheduled: Unscheduled[] = [];

  /** Places one chunk of `t`. Returns false when it cannot be placed. */
  function placeChunk(t: SchedTask): "placed" | "deadline" | "no_time" {
    const rem = remaining.get(t.id)!;
    for (;;) {
      const slot = slots[slotIdx];
      if (!slot) return "no_time";
      cursor = Math.max(cursor, slot.start);

      const needsBreak = lastTaskEnd !== null && lastTaskEnd === cursor;
      const s = needsBreak ? cursor + breakMs : cursor;
      const limit = Math.min(slot.end, t.deadline ?? Number.MAX_SAFE_INTEGER);
      const room = roundDown(limit - s, step);
      const smallest = Math.min(rem, minChunk);

      if (room < smallest) {
        if (limit < slot.end) return "deadline"; // later slots are later still
        slotIdx += 1; // this slot is used up
        continue;
      }

      const chunk = Math.min(rem, maxBlock, room);
      if (needsBreak) {
        blocks.push({
          kind: "break",
          taskId: null,
          title: "Break",
          startsAt: cursor,
          endsAt: s,
        });
      }
      blocks.push({
        kind: "task",
        taskId: t.id,
        title: t.title,
        startsAt: s,
        endsAt: s + chunk,
      });
      remaining.set(t.id, rem - chunk);
      cursor = s + chunk;
      lastTaskEnd = cursor;
      return "placed";
    }
  }

  function pickFlexible(): SchedTask {
    const sorted = [...flexible].sort(byPriority);
    if (cursor < peakStart) {
      // Fill the time before the peak window with lower-priority work.
      const filler = sorted.filter((t) => t.priority > 1);
      if (filler.length > 0) return filler[0];
    }
    return sorted[0];
  }

  for (;;) {
    let t: SchedTask;
    if (soon.length > 0) t = soon[0];
    else if (flexible.length > 0) t = pickFlexible();
    else break;

    while ((remaining.get(t.id) ?? 0) > 0) {
      const result = placeChunk(t);
      if (result !== "placed") {
        unscheduled.push({
          taskId: t.id,
          remainingMin: remaining.get(t.id)! / MIN,
          reason: result === "deadline" ? "deadline" : "no_time",
        });
        remaining.set(t.id, 0);
        break;
      }
    }

    if (soon.length > 0 && soon[0] === t) soon.shift();
    else flexible = flexible.filter((x) => x !== t);
  }

  blocks.sort((a, b) => a.startsAt - b.startsAt || a.endsAt - b.endsAt);

  const byId = new Map(input.tasks.map((t) => [t.id, t]));
  const flagged = unscheduled.some((u) =>
    isDueSoon(byId.get(u.taskId)!, input.now, o.urgentHours),
  );

  return { blocks, unscheduled, flagged };
}
