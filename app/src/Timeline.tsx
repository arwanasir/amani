import type { HomeData } from './lib/api'
import { clockIn, longDay } from './lib/time'

/** The day itself: focus minutes, then every block in order with a line at the current time. */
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
  const pct = Math.min(100, Math.round((focus.focusedMin / Math.max(1, focus.goalMin)) * 100))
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
        <div>
          <h1>{isToday ? 'Today' : 'Tomorrow'}</h1>
          <p className="muted">{longDay(data.day)}</p>
        </div>
        <div className="day-focus">
          <p>
            <strong>{focus.focusedMin}</strong> of {focus.goalMin} focus min
          </p>
          <div className="progress" role="progressbar" aria-label="Focus goal" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div style={{ width: `${pct}%` }} />
          </div>
        </div>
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
                <time>{clockIn(b.startsAt, tz)}</time>
                <div className="slot-body">
                  <p className="slot-title">
                    {b.done && <span aria-label="Done">✓ </span>}
                    {b.title}
                  </p>
                  <p className="slot-meta">
                    {current && !b.done ? `${left} min left` : `until ${clockIn(b.endsAt, tz)}`}
                    {b.kind === 'commitment' ? ' · fixed' : ''}
                  </p>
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
    </section>
  )
}
