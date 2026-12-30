import { calibrate, calibrationNote } from "./calibration";
import type { Calibration } from "./calibration";
import type { ParsedTask } from "./intake";
import { realityLine } from "./reality";
import { schedule } from "./scheduler";
import type { PeakFocus, ScheduleInput, ScheduleResult, SchedCommitment, SchedTask } from "./scheduler";
import { dayOfWeek, localToUtc, MIN } from "./time";
import { validatePlan } from "./validator";
import type { ValidationResult } from "./validator";

export type PlanProfile = {
  timezone: string;
  workStart: string;
  workEnd: string;
  peakFocus: PeakFocus;
};

export type BuiltPlan = {
  /** Tasks to store (ids are the ones used in the blocks). */
  tasks: { id: string; title: string; estimateMin: number; rawEstimateMin: number; deadline: number | null; priority: 1 | 2 | 3 }[];
  result: ScheduleResult;
  validation: ValidationResult;
  /** True when the user must decide something (urgent task did not fit) or the validator failed. */
  flagged: boolean;
  /** Safe to apply without asking when the user chose "auto": nothing flagged, nothing left over. */
  autoSafe: boolean;
  explanation: string;
  titles: Map<string, string>;
};

const addMinutes = (hhmm: string, min: number) => {
  const [h, m] = hhmm.split(":").map(Number);
  const total = Math.min(h * 60 + m + min, 23 * 60 + 59);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
};

/**
 * Turns extracted tasks into a validated plan. Pure and deterministic: given the same
 * input it gives the same output. No model, no network.
 */
export function buildDayPlan(args: {
  profile: PlanProfile;
  commitments: SchedCommitment[];
  parsed: ParsedTask[];
  day: string;
  now: number;
  /** Learned from the user's past focus sessions. Fixed-time events are never scaled. */
  calibration?: Calibration;
  /** Focus minutes on a usual recent day, for the reality check. Null or absent = say nothing. */
  typicalFocusMin?: number | null;
  newId?: () => string;
}): BuiltPlan {
  const { profile, parsed, day, now } = args;
  const newId = args.newId ?? (() => crypto.randomUUID());
  const dow = dayOfWeek(day);
  const cal = args.calibration;

  const commitments: SchedCommitment[] = [...args.commitments];
  const tasks: BuiltPlan["tasks"] = [];

  for (const p of parsed) {
    if (p.start_time) {
      // Fixed-time event (the gym at 6pm): it is a one-off commitment, not a flexible task.
      commitments.push({
        id: newId(),
        title: p.title,
        daysOfWeek: [dow],
        startTime: p.start_time,
        endTime: addMinutes(p.start_time, p.estimate_min),
      });
      continue;
    }
    // A deadline that already passed means the task is due today: never silently ignore it.
    const date = p.deadline_date && p.deadline_date < day ? day : p.deadline_date;
    tasks.push({
      id: newId(),
      title: p.title,
      estimateMin: cal?.applied ? calibrate(p.estimate_min, cal.factor) : p.estimate_min,
      rawEstimateMin: p.estimate_min,
      deadline: date ? localToUtc(date, "23:59", profile.timezone) : null,
      priority: p.priority,
    });
  }

  const input: ScheduleInput = {
    day,
    timezone: profile.timezone,
    workStart: profile.workStart,
    workEnd: profile.workEnd,
    peakFocus: profile.peakFocus,
    tasks: tasks as SchedTask[],
    commitments,
    now,
  };
  const result = schedule(input);
  const validation = validatePlan(input, result.blocks, result.unscheduled);
  const flagged = result.flagged || !validation.ok;

  const titles = new Map(tasks.map((t) => [t.id, t.title]));
  const scheduledMin = result.blocks
    .filter((b) => b.kind === "task")
    .reduce((s, b) => s + (b.endsAt - b.startsAt) / MIN, 0);

  const lines: string[] = [
    `I scheduled ${tasks.length - result.unscheduled.length} of ${tasks.length} task(s): ${scheduledMin} minutes of focus work between ${profile.workStart} and ${profile.workEnd}, with breaks and your fixed commitments kept free.`,
  ];
  for (const u of result.unscheduled) {
    const why =
      u.reason === "deadline" ? "it could not finish before its deadline" : "there was no free time left";
    lines.push(`"${titles.get(u.taskId)}": ${u.remainingMin} min not scheduled because ${why}.`);
  }
  const note = cal ? calibrationNote(cal) : null;
  if (note && tasks.some((t) => t.estimateMin !== t.rawEstimateMin)) lines.push(note);
  // What actually got a slot, per task.
  const planned = tasks.flatMap((t) => {
    const min = result.blocks.filter((b) => b.taskId === t.id && b.kind === "task").reduce((s, b) => s + (b.endsAt - b.startsAt) / MIN, 0);
    return min > 0 ? [{ title: t.title, min, priority: t.priority, deadline: t.deadline }] : [];
  });
  const reality = realityLine(planned, args.typicalFocusMin ?? null, localToUtc(day, "23:59", profile.timezone));
  if (reality) lines.push(reality);
  if (validation.flagged) {
    lines.push("A task due within 24 hours did not fully fit. Please decide what to move or drop: I will not drop it for you.");
  }
  if (!validation.ok) {
    lines.push("My own safety check found a problem with this plan, so treat it as a rough draft and check it carefully.");
  }

  const autoSafe = !flagged && validation.ok && result.unscheduled.length === 0;
  return { tasks, result, validation, flagged, autoSafe, explanation: lines.join("\n"), titles };
}
