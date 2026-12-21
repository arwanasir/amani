import { describe, expect, it } from "vitest";
import { describeWhen, parseReminder } from "../worker/reminder-parse";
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
