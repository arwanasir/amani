import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { addCommitment, ApiError, deleteCommitment, getCommitments } from './lib/api'
import type { Commitment } from './lib/api'

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** Fixed weekly commitments (classes, meetings): the planner never schedules work over them. */
export default function Commitments() {
  const [items, setItems] = useState<Commitment[] | null>(null)
  const [title, setTitle] = useState('')
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5])
  const [start, setStart] = useState('09:00')
  const [end, setEnd] = useState('10:00')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    getCommitments()
      .then(setItems)
      .catch(() => setError('Could not load your commitments. Please refresh.'))
  }, [])

  const toggle = (d: number) =>
    setDays((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d].sort()))

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const c = await addCommitment({ title, daysOfWeek: days, startTime: start, endTime: end })
      setItems((prev) => [...(prev ?? []), c])
      setTitle('')
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 400
          ? 'Please check the title, the days and that the end is after the start.'
          : 'Could not save. Please try again.',
      )
    } finally {
      setBusy(false)
    }
  }

  async function remove(id: string) {
    setError(null)
    try {
      await deleteCommitment(id)
      setItems((prev) => (prev ?? []).filter((c) => c.id !== id))
    } catch {
      setError('Could not delete. Please try again.')
    }
  }

  return (
    <div className="today">
      <div className="page-intro">
        <h2>Fixed commitments</h2>
        <p className="muted">Classes, meetings or anything that repeats weekly. Plans avoid them.</p>
      </div>

      <section className="panel">
      {items === null ? (
        !error && <p className="muted">Loading...</p>
      ) : items.length === 0 ? (
        <p className="muted">None yet. Add your first one below.</p>
      ) : (
        <ul className="commitments">
          {items.map((c) => (
            <li key={c.id}>
              <span>
                <strong>{c.title}</strong>
                <br />
                <span className="muted">
                  {c.daysOfWeek.map((d) => DAYS[d]).join(', ')}, {c.startTime} to {c.endTime}
                </span>
              </span>
              <button className="quiet" onClick={() => remove(c.id)}>
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
      </section>

      <form className="panel" onSubmit={submit}>
        <h2>Add a commitment</h2>
        <label>
          Title
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} required />
        </label>
        <div className="days">
          {DAYS.map((name, d) => (
            <label key={d} className="day">
              <input type="checkbox" checked={days.includes(d)} onChange={() => toggle(d)} />
              {name}
            </label>
          ))}
        </div>
        <div className="row">
          <label>
            Start
            <input type="time" value={start} onChange={(e) => setStart(e.target.value)} required />
          </label>
          <label>
            End
            <input type="time" value={end} onChange={(e) => setEnd(e.target.value)} required />
          </label>
        </div>
        <button disabled={busy || days.length === 0}>Add commitment</button>
      </form>
      {error && <p className="error">{error}</p>}
    </div>
  )
}
