import type { SupabaseClient } from "@supabase/supabase-js";
import { WINDOW, calibrationFactor } from "./calibration";
import type { Calibration } from "./calibration";

/** Reads the user's finished tasks (with a recorded focus time) and works out their calibration. */
export async function loadCalibration(db: SupabaseClient, userId: string): Promise<Calibration> {
  const { data, error } = await db
    .from("tasks")
    .select("estimate_min, raw_estimate_min, actual_min")
    .eq("user_id", userId)
    .eq("status", "done")
    .not("actual_min", "is", null)
    .order("created_at", { ascending: false })
    .limit(WINDOW);
  // Calibration is a nicety: if it cannot be read, plan with the plain estimates.
  if (error || !data) return { factor: 1, n: 0, applied: false };
  const samples = data
    .map((r) => ({
      raw: (r.raw_estimate_min ?? r.estimate_min) as number,
      actual: r.actual_min as number,
    }))
    .reverse(); // oldest first
  return calibrationFactor(samples);
}
