import { describe, expect, it } from "vitest";
import {
  dayPart,
  greeting,
  nextTurn,
  openingMessage,
  parseGoal,
  parseHours,
  parseName,
  parsePeak,
  parseRole,
  parseSites,
  parseTone,
  startOnboarding,
} from "../worker/chat";
import { todaysRows } from "../worker/routes/chat";
import type { ChatState, Ctx } from "../worker/chat";

const ctx = (over: Partial<Ctx> = {}): Ctx => ({
  tz: "Africa/Addis_Ababa",
  tone: "friendly",
  name: "Sara",
  now: Date.UTC(2026, 11, 16, 6, 0), // 09:00 in Addis Ababa
  ...over,
});

describe("parsers", () => {
  it("names", () => {
    expect(parseName("Sara")).toBe("Sara");
    expect(parseName("my name is Sara.")).toBe("Sara");
    expect(parseName("Hi, I'm Mary-Ann")).toBe("Mary-Ann");
    expect(parseName("")).toBeNull();
    expect(parseName("<script>")).toBeNull();
    expect(parseName("a".repeat(41))).toBeNull();
    expect(parseName("12345")).toBeNull();
  });
  it("roles", () => {
    expect(parseRole("Student")).toBe("student");
    expect(parseRole("I run a small business")).toBe("business_owner");
    expect(parseRole("Freelancer")).toBe("freelancer");
    expect(parseRole("Business owner")).toBe("business_owner");
    expect(parseRole("blah")).toBeNull();
  });
  it("hours", () => {
    expect(parseHours("8am - 4pm")).toEqual({ workStart: "08:00", workEnd: "16:00" });
    expect(parseHours("9 to 5")).toEqual({ workStart: "09:00", workEnd: "17:00" });
    expect(parseHours("08:00-18:00")).toEqual({ workStart: "08:00", workEnd: "18:00" });
    expect(parseHours("7:30am to 3:15pm")).toEqual({ workStart: "07:30", workEnd: "15:15" });
    expect(parseHours("5pm to 9am")).toBeNull();
    expect(parseHours("whenever")).toBeNull();
    expect(parseHours("1 2 3")).toBeNull();
    expect(parseHours("25:00-26:00")).toBeNull();
  });
  it("peak, tone", () => {
    expect(parsePeak("Morning")).toBe("morning");
    expect(parsePeak("late at night")).toBe("evening");
    expect(parsePeak("x")).toBeNull();
    expect(parseTone("Friendly")).toBe("friendly");
    expect(parseTone("Direct")).toBe("direct");
    expect(parseTone("Gentle")).toBe("gentle");
    expect(parseTone("x")).toBeNull();
  });
  it("goal", () => {
    expect(parseGoal("2 hours")).toBe(120);
    expect(parseGoal("1 hour")).toBe(60);
    expect(parseGoal("90 min")).toBe(90);
    expect(parseGoal("1.5h")).toBe(90);
    expect(parseGoal("3")).toBe(180);
    expect(parseGoal("45")).toBe(45);
    expect(parseGoal("5 min")).toBeNull();
    expect(parseGoal("20 hours")).toBeNull();
    expect(parseGoal("lots")).toBeNull();
  });
  it("sites", () => {
    expect(parseSites("Instagram, TikTok, Snapchat")).toEqual(["instagram.com", "tiktok.com", "snapchat.com"]);
    expect(parseSites("reddit.com and x.com")).toEqual(["reddit.com", "x.com"]);
    expect(parseSites("none")).toEqual([]);
    expect(parseSites("!!!")).toBeNull();
    expect(parseSites("")).toBeNull();
  });
});

describe("greeting", () => {
  it("is time-aware in the user's time zone", () => {
    expect(dayPart(Date.UTC(2026, 11, 16, 6, 0), "Africa/Addis_Ababa")).toBe("morning"); // 09:00
    expect(dayPart(Date.UTC(2026, 11, 16, 12, 0), "Africa/Addis_Ababa")).toBe("afternoon"); // 15:00
    expect(dayPart(Date.UTC(2026, 11, 16, 17, 0), "Africa/Addis_Ababa")).toBe("evening"); // 20:00
    expect(dayPart(Date.UTC(2026, 11, 16, 6, 0), "America/Los_Angeles")).toBe("evening"); // 22:00 the day before
  });
  it("uses the name and the tone", () => {
    expect(greeting(ctx()).text).toBe("Good morning, Sara! How are you feeling today?");
    expect(greeting(ctx({ tone: "direct" })).text).toBe("Morning, Sara. How are you doing?");
    expect(greeting(ctx({ tone: "gentle" })).text).toContain("Good morning, Sara.");
    expect(greeting(ctx()).chips.length).toBeGreaterThan(0);
  });
});

describe("onboarding by chat", () => {
  const answers = ["Sara", "Student", "8am - 4pm", "Morning", "Gentle", "2 hours", "Instagram, TikTok"];

  it("walks through all seven questions and ends with a valid profile", () => {
    let state: ChatState = startOnboarding().state;
    let last = nextTurn(state, answers[0]!, ctx());
    for (const a of answers.slice(1)) {
      state = last.replies[0]!.state;
      expect(state.mode).toBe("onboarding");
      last = nextTurn(state, a, ctx());
    }
    expect(last.saveProfile).toMatchObject({
      displayName: "Sara",
      roleType: "student",
      workStart: "08:00",
      workEnd: "16:00",
      peakFocus: "morning",
      tone: "gentle",
      dailyFocusGoalMin: 120,
      autonomy: "ask_first",
      blockedSites: ["instagram.com", "tiktok.com"],
      timezone: "Africa/Addis_Ababa",
    });
    expect(last.replies[0]!.state).toEqual({ mode: "home", stage: "ask_today" });
    expect(last.replies[0]!.mood).toBe("happy");
  });

  it("repeats the same question on an answer it cannot read and keeps the draft", () => {
    const s1 = nextTurn(startOnboarding().state, "Sara", ctx()).replies[0]!.state;
    const bad = nextTurn(s1, "banana", ctx());
    expect(bad.saveProfile).toBeUndefined();
    expect(bad.replies[0]!.state).toEqual(s1);
  });

  it("starts over safely if the time zone is invalid", () => {
    const state: ChatState = {
      mode: "onboarding",
      step: "sites",
      draft: { name: "Sara", roleType: "student", workStart: "08:00", workEnd: "16:00", peakFocus: "morning", tone: "friendly", dailyFocusGoalMin: 60 },
    };
    const r = nextTurn(state, "none", ctx({ tz: "Not/AZone" }));
    expect(r.saveProfile).toBeUndefined();
    expect(r.replies[0]!.state).toMatchObject({ mode: "onboarding", step: "name" });
  });
});

describe("home turns", () => {
  const home = (stage: "how_are_you" | "ask_today" | "idle"): ChatState => ({ mode: "home", stage });
  it("how are you -> acknowledges, then asks what's on today", () => {
    const r = nextTurn(home("how_are_you"), "Tired", ctx());
    expect(r.replies[0]!.text).toContain("What's on today?");
    expect(r.replies[0]!.state).toEqual(home("ask_today"));
  });
  it("answers a crisis message with the fixed safe reply and saves nothing", () => {
    const r = nextTurn(home("how_are_you"), "I want to die", ctx());
    expect(r.replies[0]!.text).toContain("crisis line");
    expect(r.saveProfile).toBeUndefined();
  });
  it("free text about the day is left to the planning route", () => {
    const r = nextTurn(home("ask_today"), "finish report by 3pm", ctx());
    expect(r.replies[0]!.text).toContain("Tell me what's on today");
    expect(r.saveProfile).toBeUndefined();
  });
  it("existing user without a name: asks, then stores the name", () => {
    const r = nextTurn({ mode: "ask_name" }, "my name is Sara", ctx({ name: null }));
    expect(r.saveName).toBe("Sara");
    expect(nextTurn({ mode: "ask_name" }, "???", ctx({ name: null })).saveName).toBeUndefined();
  });
});

describe("openingMessage", () => {
  const base = { hasProfile: true, hasName: true, ctx: ctx() };
  const hour = 3_600_000;
  it("new user -> onboarding; unfinished onboarding is left alone", () => {
    expect(openingMessage({ ...base, hasProfile: false, last: null })?.state).toMatchObject({ mode: "onboarding" });
    expect(
      openingMessage({ ...base, hasProfile: false, last: { state: startOnboarding().state, createdAtMs: base.ctx.now } }),
    ).toBeNull();
  });
  it("existing user without name -> asks the name once", () => {
    expect(openingMessage({ ...base, hasName: false, last: null })?.state).toEqual({ mode: "ask_name" });
    expect(openingMessage({ ...base, hasName: false, last: { state: { mode: "ask_name" }, createdAtMs: base.ctx.now } })).toBeNull();
  });
  it("greets on first open and on a new local day; only once a day", () => {
    expect(openingMessage({ ...base, last: null })?.text).toContain("Good morning, Sara");
    const idle: ChatState = { mode: "home", stage: "idle" };
    expect(openingMessage({ ...base, last: { state: idle, createdAtMs: base.ctx.now - 1 * hour } })).toBeNull();
    expect(openingMessage({ ...base, last: { state: idle, createdAtMs: base.ctx.now - 30 * hour } })).not.toBeNull();
  });
  it("greets after onboarding state when the profile now exists", () => {
    expect(
      openingMessage({ ...base, last: { state: startOnboarding().state, createdAtMs: base.ctx.now - 1000 } })?.state,
    ).toMatchObject({ mode: "home", stage: "how_are_you" });
  });
});

describe("one conversation per local day", () => {
  const tz = "Africa/Addis_Ababa";
  const now = Date.parse("2026-12-30T09:00:00+03:00");
  const row = (iso: string) => ({ created_at: iso });

  it("keeps only today's messages, by the user's own midnight", () => {
    const rows = [row("2026-12-29T23:59:00+03:00"), row("2026-12-30T00:01:00+03:00"), row("2026-12-30T08:00:00+03:00")];
    expect(todaysRows(rows, true, { tz, now })).toEqual(rows.slice(1));
  });

  it("does not split setup by day", () => {
    const rows = [row("2026-12-29T23:59:00+03:00")];
    expect(todaysRows(rows, false, { tz, now })).toEqual(rows);
  });
});
