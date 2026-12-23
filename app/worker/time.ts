/**
 * Time helpers. All instants are UTC milliseconds (numbers).
 * "Local" values (day "YYYY-MM-DD", time "HH:MM") are in the user's IANA timezone.
 * Uses only Intl, so it runs in Cloudflare Workers and Node without extra packages.
 */

export const MIN = 60_000;
export const HOUR = 3_600_000;

export const roundUp = (ms: number, step: number) => Math.ceil(ms / step) * step;
export const roundDown = (ms: number, step: number) => Math.floor(ms / step) * step;

/** Offset of `tz` from UTC at instant `utcMs`, in ms (local = utc + offset). */
function tzOffsetMs(utcMs: number, tz: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(new Date(utcMs))
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/** Converts a local day + "HH:MM" in `tz` to a UTC instant. */
export function localToUtc(day: string, hhmm: string, tz: string): number {
  const [y, m, d] = day.split("-").map(Number);
  const [hh, mm] = hhmm.split(":").map(Number);
  if (![y, m, d, hh, mm].every(Number.isFinite)) {
    throw new RangeError(`Bad local time: ${day} ${hhmm}`);
  }
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const off1 = tzOffsetMs(guess, tz);
  let utc = guess - off1;
  const off2 = tzOffsetMs(utc, tz);
  if (off2 !== off1) utc = guess - off2; // we crossed a DST change
  return utc;
}

/** Weekday of a calendar day: 0 = Sunday ... 6 = Saturday (same in every timezone). */
export function dayOfWeek(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** The calendar day ("YYYY-MM-DD") that instant `utcMs` falls on in `tz`. */
export function localDay(utcMs: number, tz: string): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(new Date(utcMs))
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}`;
}

/** The day to plan: today, or tomorrow once today's working hours are over. */
export function planningDay(tz: string, workEnd: string, now: number): string {
  const today = localDay(now, tz);
  if (now < localToUtc(today, workEnd, tz)) return today;
  return localDay(localToUtc(today, "12:00", tz) + 24 * HOUR, tz);
}

/** Ends a user's own words with exactly one punctuation mark. */
export const sentence = (text: string) => (/[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);
