import { describe, expect, it } from "vitest";
import { schedule } from "../worker/scheduler";
import type { PeakFocus, Priority, ScheduleInput, SchedCommitment, SchedTask } from "../worker/scheduler";
import { validatePlan } from "../worker/validator";
import { HOUR, localToUtc, MIN } from "../worker/time";

/**
 * Property test: for many random but reproducible inputs, whatever the
 * scheduler produces must pass the independent validator. The PRNG is seeded,
 * so a failure can be reproduced exactly from the printed case number.
 */

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ZONES = ["Africa/Addis_Ababa", "America/New_York", "Asia/Tokyo", "UTC", "Asia/Kathmandu"];
const DAYS = ["2026-12-15", "2026-03-08", "2026-11-01", "2026-12-20", "2027-01-02"];
const PEAKS: PeakFocus[] = ["morning", "afternoon", "evening"];
const pad = (n: number) => String(n).padStart(2, "0");

function makeCase(rand: () => number): ScheduleInput {
  const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
  const pick = <T,>(xs: T[]) => xs[int(0, xs.length - 1)];

  const timezone = pick(ZONES);
  const day = pick(DAYS);
  const startH = int(5, 10);
  const endH = int(startH + 2, 22);
  const workStart = `${pad(startH)}:${pad(pick([0, 15, 30]))}`;
  const workEnd = `${pad(endH)}:00`;
  const winStart = localToUtc(day, workStart, timezone);
  const now = winStart + int(-8 * 60, 14 * 60) * MIN + int(0, 59) * 1000;

  const tasks: SchedTask[] = Array.from({ length: int(0, 8) }, (_, i) => ({
    id: `t${i}`,
    title: `Task ${i}`,
    estimateMin: pick([1, 5, 12, 25, 30, 45, 60, 90, 120, 200, 400]),
    deadline: rand() < 0.5 ? null : now + int(-2 * 60, 60 * 60) * MIN,
    priority: pick<Priority>([1, 2, 3]),
  }));

  const commitments: SchedCommitment[] = Array.from({ length: int(0, 3) }, (_, i) => {
    const sh = int(6, 20);
    return {
      id: `c${i}`,
      title: `Commitment ${i}`,
      daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
      startTime: `${pad(sh)}:${pad(pick([0, 20, 45]))}`,
      endTime: `${pad(Math.min(sh + int(0, 3), 23))}:${pad(pick([0, 30]))}`,
    };
  });

  return { day, timezone, workStart, workEnd, peakFocus: pick(PEAKS), tasks, commitments, now };
}

describe("scheduler + validator property test", () => {
  it("every generated plan is accepted by the validator (1000 seeded cases)", () => {
    const rand = mulberry32(20261214);
    let withBlocks = 0;
    let flagged = 0;
    for (let n = 0; n < 1000; n++) {
      const input = makeCase(rand);
      const r = schedule(input);
      const v = validatePlan(input, r.blocks, r.unscheduled);
      if (!v.ok) {
        throw new Error(
          `case ${n} failed: ${JSON.stringify(v.violations)}\ninput: ${JSON.stringify(input)}`,
        );
      }
      expect(v.flagged).toBe(r.flagged);
      if (r.blocks.some((b) => b.kind === "task")) withBlocks++;
      if (r.flagged) flagged++;
    }
    // Sanity: the generator really exercises the scheduler and the flagged path.
    expect(withBlocks).toBeGreaterThan(300);
    expect(flagged).toBeGreaterThan(0);
    void HOUR;
  });
});
