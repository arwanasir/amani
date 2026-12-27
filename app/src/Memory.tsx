import { useEffect, useState } from 'react'
import { deleteFact, getFacts } from './lib/api'
import type { Fact } from './lib/api'

/** The facts Amani saved from chat. Each one can be deleted; they are gone from the next reply on. */
export default function Memory() {
  const [items, setItems] = useState<Fact[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    getFacts()
      .then(setItems)
      .catch(() => setError('Could not load what Amani remembers. Please refresh.'))
  }, [])

  async function remove(key: string) {
    setError(null)
    try {
      await deleteFact(key)
      setItems((prev) => (prev ?? []).filter((f) => f.key !== key))
    } catch {
      setError('Could not delete. Please try again.')
    }
  }

  return (
    <div className="today">
      <div className="page-intro">
        <h2>What I remember about you</h2>
        <p className="muted">
          Things you mentioned in chat that are worth keeping. They are sent to the AI model with your messages.
        </p>
      </div>
      <section className="panel">
        {items === null ? (
          !error && <p className="muted">Loading...</p>
        ) : items.length === 0 ? (
          <p className="muted">Nothing yet. Tell Amani about yourself in the chat.</p>
        ) : (
          <ul className="commitments">
            {items.map((f) => (
              <li key={f.key}>
                <span>
                  <strong>{f.key}</strong>
                  <br />
                  <span className="muted">{f.value}</span>
                </span>
                <button className="quiet" onClick={() => remove(f.key)} aria-label={`Forget ${f.key}`}>
                  Forget
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {error && <p className="error">{error}</p>}
    </div>
  )
}
