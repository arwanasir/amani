type Block = { kind: 'task' | 'break' | 'commitment'; taskId: string | null; title: string; startsAt: string; endsAt: string }

/** Turns a day's blocks into an iCalendar file that Google Calendar, Outlook and phones can import. */

const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')

const escape = (s: string) => s.replace(/\\/g, '\\\\').replace(/[;,]/g, (c) => `\\${c}`).replace(/\r?\n|\r/g, '\\n')

/** Lines longer than 75 bytes must continue on the next line, which starts with a space. */
function fold(line: string): string {
  const bytes = new TextEncoder()
  let out = ''
  let used = 0
  for (const ch of line) {
    const size = bytes.encode(ch).length
    if (used + size > 75) {
      out += '\r\n '
      used = 1
    }
    out += ch
    used += size
  }
  return out
}

/** Breaks are left out: they are gaps in a calendar, not appointments. */
export const calendarBlocks = <T extends Block>(blocks: T[]) => blocks.filter((b) => b.kind !== 'break')

export function toIcs(day: string, blocks: Block[], nowMs: number): string {
  const seen = new Map<string, number>()
  const events = calendarBlocks(blocks).flatMap((b) => {
    // The same task or commitment keeps its id across downloads, so calendars that honour ids update it.
    const key = b.taskId ?? b.title
    const n = (seen.get(key) ?? 0) + 1
    seen.set(key, n)
    return [
      'BEGIN:VEVENT',
      `UID:${day}-${encodeURIComponent(key)}-${n}@amani`,
      `DTSTAMP:${stamp(nowMs)}`,
      `DTSTART:${stamp(Date.parse(b.startsAt))}`,
      `DTEND:${stamp(Date.parse(b.endsAt))}`,
      `SUMMARY:${escape(b.title)}`,
      'END:VEVENT',
    ]
  })
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Amani//Day plan//EN', 'CALSCALE:GREGORIAN', ...events, 'END:VCALENDAR']
    .map(fold)
    .join('\r\n') + '\r\n'
}
