import { useEffect, useState } from 'react'
import { deleteDay, deleteFact, forgetEverything, getDays, getFacts } from './lib/api'
import type { Fact, PastDay } from './lib/api'
import { dayLabel } from './lib/day-label'

/** What Amani remembers: saved facts and daily summaries. Each can be deleted, or all of it at once. */
export default function Memory() {
  const [facts, setFacts] = useState<Fact[] | null>(null)
  const [days, setDays] = useState<PastDay[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const failed = () => setError('Could not load what Amani remembers. Please refresh.')
    getFacts().then(setFacts).catch(failed)
    getDays().then(setDays).catch(failed)
  }, [])

  async function run(action: () => Promise<unknown>, after: () => void) {
    setError(null)
    setBusy(true)
    try {
      await action()
      after()
    } catch {
      setError('Could not delete. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  const removeFact = (key: string) => run(() => deleteFact(key), () => setFacts((prev) => (prev ?? []).filter((f) => f.key !== key)))

  function removeDay(day: string) {
    if (!window.confirm(`Delete ${dayLabel(day)}? Its chat and summary are erased for good.`)) return
    void run(() => deleteDay(day), () => setDays((prev) => (prev ?? []).filter((d) => d.day !== day)))
  }

  function forgetAll() {
    if (!window.confirm('Forget everything? All saved facts, your chat history and all daily summaries are erased for good. Your profile, plans, tasks, focus sessions and reminders stay.')) return
    void run(forgetEverything, () => {
      setFacts([])
      setDays([])
    })
  }

  const summaries = days?.filter((d) => d.summary) ?? null

  return (
    <div className="today">
      <div className="page-intro">
        <h2>What Amani remembers</h2>
        <p className="muted">These are sent to the AI model with your messages. The Activity log keeps its own record of what Amani did until you delete your account.</p>
      </div>
      <section className="panel">
        <strong>Facts</strong>
        {facts === null ? (
          !error && <p className="muted">Loading...</p>
        ) : facts.length === 0 ? (
          <p className="muted">Nothing yet. Tell Amani about yourself in the chat.</p>
        ) : (
          <ul className="commitments">
            {facts.map((f) => (
              <li key={f.key}>
                <span>
                  <strong>{f.key}</strong> <span className="muted">· {f.category}</span>
                  <br />
                  <span className="muted">{f.value}</span>
                </span>
                <button className="quiet" disabled={busy} onClick={() => removeFact(f.key)} aria-label={`Forget ${f.key}`}>
                  Forget
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="panel">
        <strong>Daily summaries</strong>
        {summaries === null ? (
          !error && <p className="muted">Loading...</p>
        ) : summaries.length === 0 ? (
          <p className="muted">None yet. One is written for each day you plan or focus.</p>
        ) : (
          <ul className="commitments">
            {summaries.map((d) => (
              <li key={d.day}>
                <span>
                  <strong>{dayLabel(d.day)}</strong>
                  <br />
                  <span className="muted">{d.summary}</span>
                </span>
                <button className="quiet" disabled={busy} onClick={() => removeDay(d.day)} aria-label={`Delete ${dayLabel(d.day)}`}>
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <div>
        <button className="danger" disabled={busy} onClick={forgetAll}>
          Forget everything
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  )
}
