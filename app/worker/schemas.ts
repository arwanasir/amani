import { z } from "zod";

export const time = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, "Use HH:MM (24-hour)")
  .transform((v) => v.slice(0, 5));

const isTimezone = (v: string) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: v });
    return true;
  } catch {
    return false;
  }
};

export const ROLE_TYPES = [
  "student",
  "teacher",
  "employee",
  "business_owner",
  "freelancer",
  "other",
] as const;
export const PEAK_FOCUS = ["morning", "afternoon", "evening"] as const;
export const TONES = ["friendly", "direct", "gentle"] as const;
export const AUTONOMY = ["ask_first", "auto"] as const;

/** Body accepted by PUT /api/profile. Unknown keys are dropped. */
export const profileInput = z
  .object({
    roleType: z.enum(ROLE_TYPES),
    timezone: z.string().refine(isTimezone, "Unknown timezone"),
    workStart: time,
    workEnd: time,
    peakFocus: z.enum(PEAK_FOCUS),
    tone: z.enum(TONES),
    dailyFocusGoalMin: z.number().int().min(15).max(720),
    autonomy: z.enum(AUTONOMY),
  })
  .refine((p) => p.workEnd > p.workStart, {
    message: "Work end must be after work start",
    path: ["workEnd"],
  });

export type ProfileInput = z.infer<typeof profileInput>;

/** Body accepted by POST /api/commitments. 0 = Sunday ... 6 = Saturday. */
export const commitmentInput = z
  .object({
    title: z.string().trim().min(1).max(80),
    daysOfWeek: z
      .array(z.number().int().min(0).max(6))
      .min(1)
      .max(7)
      .refine((d) => new Set(d).size === d.length, "Days must be unique"),
    startTime: time,
    endTime: time,
  })
  .refine((c) => c.endTime > c.startTime, {
    message: "End must be after start",
    path: ["endTime"],
  });

export type CommitmentInput = z.infer<typeof commitmentInput>;
