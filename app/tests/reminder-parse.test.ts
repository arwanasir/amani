import { describe, expect, it } from "vitest";
import { describeWhen, parseReminder, parseReminders } from "../worker/reminder-parse";
import { localToUtc } from "../worker/time";

const tz = "Africa/Addis_Ababa"; // UTC+3, no DST
const now = localToUtc("2026-12-21", "10:00", tz);
const at = (day: string, t: string) => localToUtc(day, t, tz);

describe("parseReminder", () => {
  it("ignores text that is not a reminder", () => {
    expect(parseReminder("call my mom at 5pm", now, tz)).toBeNull();
  });
  it("reads a time with am/pm", () => {
    expect(parseReminder("remind me to call mom at 5pm", now, tz)).toEqual({ kind: "ok", what: "call mom", remindAtMs: at("2026-12-21", "17:00") });
    expect(parseReminder("Remind me to stretch at 5:30 pm.", now, tz)).toMatchObject({ kind: "ok", what: "stretch", remindAtMs: at("2026-12-21", "17:30") });
  });
  it("reads 24-hour times", () => {
    expect(parseReminder("remind me to submit the form at 14:00", now, tz)).toMatchObject({ kind: "ok", remindAtMs: at("2026-12-21", "14:00") });
  });
  it("a time that already passed today means tomorrow", () => {
    expect(parseReminder("remind me to call mom at 9am", now, tz)).toMatchObject({ kind: "ok", remindAtMs: at("2026-12-22", "09:00") });
  });
  it("understands tomorrow", () => {
    expect(parseReminder("remind me tomorrow to pay rent at 8am", now, tz)).toMatchObject({ kind: "ok", what: "pay rent", remindAtMs: at("2026-12-22", "08:00") });
  });
  it("reads relative times", () => {
    expect(parseReminder("remind me in 20 minutes to stretch", now, tz)).toEqual({ kind: "ok", what: "stretch", remindAtMs: now + 20 * 60_000 });
    expect(parseReminder("remind me to drink water in 2 hours", now, tz)).toEqual({ kind: "ok", what: "drink water", remindAtMs: now + 2 * 3_600_000 });
  });
  it("does not guess a bare hour", () => {
    expect(parseReminder("remind me to call mom at 5", now, tz)).toMatchObject({ kind: "ambiguous", what: "call mom" });
  });
  it("asks for a time when there is none, and does not read plain numbers as times", () => {
    expect(parseReminder("remind me to buy 3 apples", now, tz)).toMatchObject({ kind: "no_time" });
    expect(parseReminder("remind me about the exam", now, tz)).toMatchObject({ kind: "no_time" });
  });
  it("rejects impossible times", () => {
    expect(parseReminder("remind me to sleep at 25:00", now, tz)).toMatchObject({ kind: "no_time" });
    expect(parseReminder("remind me to x at 13pm", now, tz)).toMatchObject({ kind: "no_time" });
    expect(parseReminder("remind me in 0 minutes to x", now, tz)).toMatchObject({ kind: "no_time" });
  });
});

describe("describeWhen", () => {
  it("says today, tomorrow or the date", () => {
    expect(describeWhen(at("2026-12-21", "17:00"), now, tz)).toBe("17:00 today");
    expect(describeWhen(at("2026-12-22", "08:00"), now, tz)).toBe("08:00 tomorrow");
    expect(describeWhen(at("2026-12-24", "08:00"), now, tz)).toBe("08:00 on 2026-12-24");
  });
});

describe("several reminders in one message", () => {
  const tz = "Africa/Addis_Ababa";
  const now = Date.parse("2026-12-27T15:00:00+03:00");
  const at = (hhmm: string, day = "27") => Date.parse(`2026-12-${day}T${hhmm}:00+03:00`);

  it("gives each time its own reminder", () => {
    expect(parseReminders("remind me to stretch in 10 minutes and to call Abel in 2 hours", now, tz)).toEqual([
      { what: "stretch", remindAtMs: at("15:10") },
      { what: "call Abel", remindAtMs: at("17:00") },
    ]);
    expect(parseReminders("remind me in 5 minutes to stretch and drink water, then at 5pm to eat", now, tz)).toEqual([
      { what: "stretch and drink water", remindAtMs: at("15:05") },
      { what: "eat", remindAtMs: at("17:00") },
    ]);
  });

  it("keeps 'and' inside one task", () => {
    expect(parseReminders("remind me to call mom and dad at 5pm and stretch in 10 minutes", now, tz)).toEqual([
      { what: "call mom and dad", remindAtMs: at("17:00") },
      { what: "stretch", remindAtMs: at("15:10") },
    ]);
  });

  it("carries 'tomorrow' on to the later times", () => {
    expect(parseReminders("remind me tomorrow to pay rent at 8am and call Sara at 9am", now, tz)).toEqual([
      { what: "pay rent", remindAtMs: at("08:00", "28") },
      { what: "call Sara", remindAtMs: at("09:00", "28") },
    ]);
  });

  it("leaves a single time to parseReminder", () => {
    expect(parseReminders("remind me to call mom and dad at 5pm", now, tz)).toBeNull();
    expect(parseReminders("stretch in 10 minutes and eat in 1 hour", now, tz)).toBeNull();
  });

  it("sets nothing when it cannot be sure", () => {
    expect(parseReminders("remind me to stretch at 5 and call Abel at 6pm", now, tz)).toBe("unclear");
    expect(parseReminders("remind me in 10 minutes or in 20 minutes to stretch", now, tz)).toBe("unclear");
  });
});
