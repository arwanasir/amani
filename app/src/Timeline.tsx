import type { HomeData } from './lib/api'
import { calendarBlocks, toIcs } from './lib/ics'
import { clockIn, longDay } from './lib/time'

function download(day: string, blocks: HomeData['blocks']) {
  const url = URL.createObjectURL(new Blob([toIcs(day, blocks, Date.now())], { type: 'text/calendar;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `amani-${day}.ics`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** The day itself: every block in order, with a line at the current time. */
export default function Timeline({
  data,
  now,
  busy,
  onStart,
}: {
  data: HomeData
  now: number
  busy: boolean
  onStart: (block: HomeData['blocks'][number], minutes: number) => void
}) {
  const { focus, timezone: tz, blocks } = data
  const isToday = data.day === data.today
  const proposed = data.status === 'proposed'
  // The "now" line goes above the first block that has not started yet.
  const nextIndex = blocks.findIndex((b) => Date.parse(b.startsAt) > now)
  const nowRow = (
    <li className="now-line" key="now">
      <span>Now {clockIn(now, tz)}</span>
    </li>
  )

  return (
    <section className="day-col" aria-label="Your day">
      <header className="day-head">
        <h2>{isToday ? 'Your day' : 'Tomorrow'}</h2>
        <p className="muted">{longDay(data.day)}</p>
      </header>

      {proposed && blocks.length > 0 && <p className="proposed-note">Proposed. Nothing is scheduled until you approve it.</p>}

      {blocks.length === 0 ? (
        <div className="day-empty">
          <h2>Nothing planned yet</h2>
          <p>Tell Amani what is on your plate, in your own words. It will build the day and ask before applying it.</p>
        </div>
      ) : (
        <ol className={proposed ? 'agenda proposed' : 'agenda'}>
          {blocks.flatMap((b, i) => {
            const start = Date.parse(b.startsAt)
            const end = Date.parse(b.endsAt)
            const current = isToday && start <= now && now < end
            const left = Math.ceil((end - now) / 60_000)
            const state = b.done ? 'done' : current ? 'current' : end <= now ? 'past' : ''
            const row = (
              <li key={`${b.startsAt}-${i}`} className={`slot ${b.kind} ${state}`}>
                <time>
                  {clockIn(b.startsAt, tz)}
                  <span>{clockIn(b.endsAt, tz)}</span>
                </time>
                <span className="dot" aria-hidden="true">{b.done ? '✓' : ''}</span>
                <div className="slot-body">
                  <p className="slot-title">
                    {b.title}
                    {b.done && <span className="sr-only"> (done)</span>}
                    {b.kind === 'commitment' && <span className="tag">Fixed</span>}
                  </p>
                  {current && !b.done && <p className="slot-left"><strong>{left}</strong> min left</p>}
                  {current && b.kind === 'task' && !b.done && !proposed && !focus.active && (
                    <button type="button" disabled={busy} onClick={() => onStart(b, left)}>
                      Start focus
                    </button>
                  )}
                </div>
              </li>
            )
            return isToday && i === nextIndex ? [nowRow, row] : [row]
          })}
          {isToday && nextIndex === -1 && nowRow}
        </ol>
      )}

      {data.unscheduled.length > 0 && (
        <p className="warning">Did not fit: {data.unscheduled.map((u) => `${u.title} (${u.remainingMin} min)`).join(', ')}</p>
      )}

      {data.status === 'approved' && calendarBlocks(blocks).length > 0 && (
        <div className="calendar-export">
          <button type="button" className="secondary" onClick={() => download(data.day, blocks)}>
            Add to my calendar
          </button>
          <p className="muted">Downloads a copy for Google Calendar or Outlook. It does not sync: after a re-plan, download again and remove old events.</p>
        </div>
      )}
    </section>
  )
}
