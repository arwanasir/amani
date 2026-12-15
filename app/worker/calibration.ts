/**
 * Estimate calibration: learns how long this user's tasks really take. Pure maths, no model.
 * Inputs are finished tasks with the estimate BEFORE calibration (raw) and the focused minutes (actual),
 * so a correction is never applied on top of an earlier correction.
 */

export type Sample = { raw: number; actual: number };
export type Calibration = {
  /** Multiply estimates by this. 1 when there is not enough data. */
  factor: number;
  /** How many finished tasks the factor is based on. */
  n: number;
  applied: boolean;
};

export const MIN_SAMPLES = 3;
export const WINDOW = 20;
export const MIN_FACTOR = 0.6;
export const MAX_FACTOR = 2.0;
/** Tasks shorter than this say little about estimating skill (a stray click, a quick tick). */
export const MIN_USEFUL_MIN = 5;
const STEP = 5;

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

/** `samples` must be ordered oldest first. Uses the latest WINDOW usable ones. */
export function calibrationFactor(samples: Sample[]): Calibration {
  const usable = samples
    .filter((s) => Number.isFinite(s.raw) && Number.isFinite(s.actual) && s.raw >= MIN_USEFUL_MIN && s.actual >= MIN_USEFUL_MIN)
    .slice(-WINDOW);
  if (usable.length < MIN_SAMPLES) return { factor: 1, n: usable.length, applied: false };
  const ratio = median(usable.map((s) => s.actual / s.raw));
  const factor = Math.min(MAX_FACTOR, Math.max(MIN_FACTOR, Math.round(ratio * 100) / 100));
  return { factor, n: usable.length, applied: true };
}

/** Scales an estimate and rounds UP to the 5-minute grid (never below 5, never above the 720 minute limit). */
export function calibrate(estimateMin: number, factor: number): number {
  const scaled = Math.ceil((estimateMin * factor) / STEP) * STEP;
  return Math.min(720, Math.max(STEP, scaled));
}

/** One plain sentence for the plan explanation, or null when nothing was adjusted. */
export function calibrationNote(c: Calibration): string | null {
  if (!c.applied || c.factor === 1) return null;
  const dir = c.factor > 1 ? "longer" : "shorter";
  return `I adjusted your estimates by x${c.factor} (your finished tasks usually take ${dir} than you plan), based on your last ${c.n} finished tasks.`;
}
