import type { ParsedTask } from "./intake";
import type { PlanBody } from "./day-service";
import { REALITY_PREFIX } from "./reality";

/**
 * Words for the planning part of the chat. Everything Amani says about a plan is built
 * here from the real saved plan, never written by the model, so it can't claim a change
 * that did not happen.
 */

export type PlanCard = {
  type: "plan";
  /** "replan" cards come from a check-in: they have no Change button. */
  kind?: "plan" | "replan";
  messageKind: "proposed" | "approved";
  planId: string;
  day: string;
  flagged: boolean;
  explanation: string | null;
  timezone: string;
  /** What the user asked for, kept so "Change" can plan again from it. */
  original: string;
  blocks: PlanBody["blocks"];
  unscheduled: PlanBody["unscheduled"];
};

/** A button card that opens another screen of the app. */
export type OpenCard = { type: "open"; view: "focus"; auto?: boolean };

export const SKIP_CHIP = "Skip, plan it now";

export function isSkip(text: string): boolean {
  return /^\s*(skip|no|nope|nothing|none|that'?s (all|it)|it'?s fine|plan it( now)?|go ahead|skip, plan it now)[\s.!]*$/i.test(text);
}

/** At most two questions, and only for information that is really missing. */
export function followUpQuestions(tasks: ParsedTask[]): string[] {
  const qs: string[] = [];
  const guessed = tasks.filter((t) => t.estimate_guessed === true && !t.start_time);
  if (guessed.length > 0) {
    const names = guessed.slice(0, 2).map((t) => `"${t.title}"`).join(" and ");
    qs.push(`How long will ${names} take? I only guessed.`);
  }
  const hasTiming = tasks.some((t) => t.deadline_date !== null || (t.start_time ?? null) !== null);
  if (!hasTiming) qs.push("Is anything due today, or fixed at a set time, that I should plan around?");
  return qs.slice(0, 2);
}

export function questionsText(qs: string[]): string {
  const list = qs.length === 1 ? qs[0] : qs.map((q, i) => `${i + 1}. ${q}`).join("\n");
  return `${qs.length === 1 ? "One quick question so the plan is right:" : "Two quick questions so the plan is right:"}\n${list}\nOr tap Skip and I'll plan with my best guess.`;
}

export function mergeText(original: string, answer: string, change: boolean): string {
  return `${original}\n\n${change ? "Change requested by the user" : "More details from the user"}: ${answer}`.slice(0, 2000);
}

const mins = (n: number) => (n >= 60 ? `${Math.floor(n / 60)}h${n % 60 ? ` ${n % 60}m` : ""}` : `${n}m`);

const dayLabel = (day: string) =>
  new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "short", timeZone: "UTC" }).format(
    new Date(`${day}T12:00:00Z`),
  );

/** Plain summary of exactly what was saved. */
export function planSummary(body: PlanBody, autonomy: string): string {
  const focus = body.blocks.filter((b) => b.kind === "task");
  const focusMin = focus.reduce((a, b) => a + (Date.parse(b.endsAt) - Date.parse(b.startsAt)) / 60_000, 0);
  const fixed = body.blocks.filter((b) => b.kind === "commitment").length;
  const parts = [`${focus.length} focus block${focus.length === 1 ? "" : "s"} (${mins(Math.round(focusMin))})`];
  if (fixed > 0) parts.push(`${fixed} fixed event${fixed === 1 ? "" : "s"}`);
  parts.push("breaks included");
  let text = `Here's your plan for ${dayLabel(body.plan.day)}: ${parts.join(", ")}.`;
  if (body.unscheduled.length > 0) {
    text += ` ${body.unscheduled.length} task${body.unscheduled.length === 1 ? " doesn't" : "s don't"} fully fit.`;
  }
  if (body.autoApplied) text += " I applied it automatically because everything fits.";
  else if (autonomy === "auto") text += " I did not apply it automatically: something needs your decision.";
  else text += " Nothing is applied until you approve it.";
  const reality = body.plan.explanation?.split("\n").find((l) => l.startsWith(REALITY_PREFIX));
  return reality ? `${text}\n\n${reality}` : text;
}

export function makeCard(body: PlanBody, timezone: string, original: string): PlanCard {
  return {
    type: "plan",
    messageKind: body.plan.status,
    planId: body.plan.id,
    day: body.plan.day,
    flagged: body.plan.flagged,
    explanation: body.plan.explanation,
    timezone,
    original,
    blocks: body.blocks,
    unscheduled: body.unscheduled,
  };
}
