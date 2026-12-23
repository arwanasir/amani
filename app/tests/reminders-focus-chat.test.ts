import { describe, expect, it } from "vitest";
import { parseIntent } from "../worker/chat-intents";
import { parseExtensionMessage } from "../src/lib/extension-messages";
import { parseReminder, resolveMeridiem } from "../worker/reminder-parse";

const tz = "Africa/Addis_Ababa"; // UTC+3, no daylight saving
const at = (iso: string) => Date.parse(iso);

const pendingFrom = (text: string, now: number) => {
  const r = parseReminder(text, now, tz);
  if (r?.kind !== "ambiguous") throw new Error("expected ambiguous");
  return r.pending;
};

describe("am/pm follow-up", () => {
  const now = at("2026-12-23T15:00:00+03:00");

  it("'tomorrow at 9' then 'am' or 'pm' lands on tomorrow", () => {
    const p = pendingFrom("remind me tomorrow at 9", now);
    expect(resolveMeridiem("am", p, now, tz)).toEqual({ what: "that", remindAtMs: at("2026-12-24T09:00:00+03:00") });
    expect(resolveMeridiem("9pm", p, now, tz)!.remindAtMs).toBe(at("2026-12-24T21:00:00+03:00"));
    expect(resolveMeridiem("in the morning", p, now, tz)!.remindAtMs).toBe(at("2026-12-24T09:00:00+03:00"));
  });

  it("keeps the same date when the answer comes after midnight", () => {
    const p = pendingFrom("remind me to call mom tomorrow at 9", at("2026-12-23T23:58:00+03:00"));
    expect(resolveMeridiem("am", p, at("2026-12-24T00:02:00+03:00"), tz)).toEqual({ what: "call mom", remindAtMs: at("2026-12-24T09:00:00+03:00") });
  });

  it("without a day, takes the next time that hour comes", () => {
    const p = pendingFrom("remind me to stretch at 5", now);
    expect(resolveMeridiem("pm", p, now, tz)!.remindAtMs).toBe(at("2026-12-23T17:00:00+03:00"));
    expect(resolveMeridiem("am", p, now, tz)!.remindAtMs).toBe(at("2026-12-24T05:00:00+03:00"));
  });

  it("ignores anything that is not an am/pm answer", () => {
    const p = pendingFrom("remind me at 9", now);
    for (const t of ["plan my day", "i am tired", "9", "amazing", "13pm"]) expect(resolveMeridiem(t, p, now, tz), t).toBeNull();
  });
});

describe("focus with a length", () => {
  it("reads the minutes and the goal", () => {
    expect(parseIntent("focus for 25 minutes")).toEqual({ kind: "start_focus", minutes: 25 });
    expect(parseIntent("Let's focus for 1 hour on my report")).toEqual({ kind: "start_focus", minutes: 60, goal: "my report" });
    expect(parseIntent("start a 45 min focus session")).toEqual({ kind: "start_focus", minutes: 45 });
    expect(parseIntent("start focus")).toEqual({ kind: "start_focus" });
    expect(parseIntent("I need to focus for 2 hours today and also call mom")).toBeNull();
  });
});

describe("extension status message", () => {
  const origin = "https://amani.example";
  it("accepts two booleans and nothing else", () => {
    const m = { source: "amani-extension", type: "status", granted: false, blocking: false, extra: "x" };
    expect(parseExtensionMessage(m, origin, origin)).toEqual({ type: "status", granted: false, blocking: false });
    expect(parseExtensionMessage({ ...m, granted: "yes" }, origin, origin)).toBeNull();
  });
});
