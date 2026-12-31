import { clockIn, localDayOf } from './time'

export type ZoneMismatch = { device: string; saved: string; deviceTime: string; savedTime: string }

/**
 * Amani saves one time zone per account, so a second device (or a shared login) can show another
 * clock. Null when both zones read the same time right now, even if their names differ.
 */
export function zoneMismatch(saved: string, device: string, now: number): ZoneMismatch | null {
  const read = (tz: string) => `${localDayOf(now, tz)} ${clockIn(now, tz)}`
  if (read(saved) === read(device)) return null
  return { device, saved, deviceTime: clockIn(now, device), savedTime: clockIn(now, saved) }
}
