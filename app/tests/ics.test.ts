import { describe, expect, it } from "vitest";
import { toIcs } from "../src/lib/ics";

const block = (title: string, startsAt: string, endsAt: string, kind: "task" | "break" | "commitment" = "task", taskId: string | null = null) =>
  ({ kind, taskId, title, startsAt, endsAt });
const NOW = Date.parse("2026-12-26T08:00:00.000Z");

describe("calendar export", () => {
  const ics = toIcs(
    "2026-12-26",
    [
      block("Read chapter 3, notes; review", "2026-12-26T06:00:00.000Z", "2026-12-26T06:45:00.000Z", "task", "t1"),
      block("Break", "2026-12-26T06:45:00.000Z", "2026-12-26T06:55:00.000Z", "break"),
      block("Read chapter 3, notes; review", "2026-12-26T06:55:00.000Z", "2026-12-26T07:10:00.000Z", "task", "t1"),
      block("Lecture", "2026-12-26T11:00:00.000Z", "2026-12-26T12:00:00.000Z", "commitment"),
    ],
    NOW,
  );

  it("has one event per task or commitment block, and none for breaks", () => {
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(3);
    expect(ics).not.toContain("SUMMARY:Break");
  });

  it("writes UTC times and escapes punctuation", () => {
    expect(ics).toContain("DTSTART:20261226T060000Z\r\nDTEND:20261226T064500Z");
    expect(ics).toContain("SUMMARY:Read chapter 3\\, notes\\; review\r\n");
  });

  it("gives each part of a split task its own id", () => {
    expect(ics).toContain("UID:2026-12-26-t1-1@amani");
    expect(ics).toContain("UID:2026-12-26-t1-2@amani");
  });

  it("folds long lines to 75 bytes without splitting a character", () => {
    const long = toIcs("2026-12-26", [block("ሰላም ".repeat(40), "2026-12-26T06:00:00.000Z", "2026-12-26T07:00:00.000Z")], NOW);
    for (const line of long.split("\r\n")) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(long.replace(/\r\n /g, "")).toContain(`SUMMARY:${"ሰላም ".repeat(40)}`);
  });
});
