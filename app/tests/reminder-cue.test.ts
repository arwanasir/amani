import { describe, expect, it } from "vitest";
import { namesATime } from "../worker/reminder-parse";

describe("a model reminder needs a time from the user", () => {
  it.each([
    "please remind me about the library book",
    "remind me to read chapter 4",
    "remind me tomorrow about my report",
    "can you remind me later to call Abel",
  ])("asks: %s", (text) => expect(namesATime(text)).toBe(false));

  it.each([
    "can you ping me to drink water in about half an hour",
    "remind me at 5 to call mom",
    "nudge me in ten minutes",
    "remind me to stretch at five",
    "17:30, gym",
    "5pm please",
    "tomorrow morning please",
    "in 20 mins",
  ])("allows: %s", (text) => expect(namesATime(text)).toBe(true));

  it("accepts a yes only when Amani proposed a time", () => {
    expect(namesATime("yes please", "Shall I remind you at 17:00?")).toBe(true);
    expect(namesATime("yes please", "Shall I remind you about it?")).toBe(false);
    expect(namesATime("remind me about the book", "Reminder set for 11:10 today.")).toBe(false);
  });
});
