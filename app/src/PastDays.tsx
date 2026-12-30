import { useEffect, useState } from 'react'
import { deleteDay, getDay, getDays } from './lib/api'
import type { PastDay, PastDayDetail } from './lib/api'
import { dayLabel } from './lib/day-label'

const time = (iso: string, timeZone: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone })

/** A read-only journal of earlier days: what was summed up, what was planned and done, focus time. */
export default function PastDays() {
  const [days, setDays] = useState<PastDay[] | null>(null)
  const [open, setOpen] = useState<PastDayDetail | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    getDays()
      .then(setDays)
      .catch(() => setError('Could not load your past days. Please refresh.'))
  }, [])

  async function toggle(day: string) {
    setError(null)
    if (open?.day === day) return setOpen(null)
    try {
      setOpen(await getDay(day))
    } catch {
      setError('Could not load that day. Please try again.')
    }
  }

  async function remove(day: string) {
    if (!window.confirm(`Delete ${dayLabel(day)}? Its chat and summary are erased for good. Plans, tasks and focus sessions stay.`)) return
    setError(null)
    try {
      await deleteDay(day)
      setDays((prev) => (prev ?? []).filter((d) => d.day !== day))
    } catch {
      setError('Could not delete. Please try again.')
    }
  }

  return (
    <div className="today settings">
      <div className="page-intro">
        <h1>Past days</h1>
        <p className="muted">A read-only journal, written from your plans and focus sessions.</p>
      </div>
      {error && <p className="error">{error}</p>}
      {days === null ? (
        !error && <p className="muted">Loading...</p>
      ) : days.length === 0 ? (
        <p className="muted">No past days yet. Plan today and it will appear here tomorrow.</p>
      ) : (
        days.map((d) => {
          const detail = open?.day === d.day ? open : null
          const tasks = detail?.blocks.filter((b) => b.kind === 'task') ?? []
          return (
            <section className="panel" key={d.day}>
              <h2>{dayLabel(d.day)}</h2>
              <p>{d.summary ?? 'No summary for this day.'}</p>
              <p className="muted">{d.focusedMin} min focused</p>
              {detail &&
                (tasks.length === 0 ? (
                  <p className="muted">No approved plan with tasks on this day.</p>
                ) : (
                  <ul className="sessions">
                    {tasks.map((b) => (
                      <li key={`${b.taskId}-${b.startsAt}`}>
                        <span>{b.title}</span>
                        <span className="muted">
                          {time(b.startsAt, detail.timezone)} · {b.done ? 'Done' : 'Not done'}
                        </span>
                      </li>
                    ))}
                  </ul>
                ))}
              <div className="day-actions">
                <button className="secondary" aria-expanded={Boolean(detail)} onClick={() => toggle(d.day)}>
                  {detail ? 'Hide plan' : 'Show plan'}
                </button>
                <button className="quiet" onClick={() => remove(d.day)} aria-label={`Delete ${dayLabel(d.day)}`}>
                  Delete
                </button>
              </div>
            </section>
          )
        })
      )}
    </div>
  )
}
