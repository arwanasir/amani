import { useEffect, useState } from 'react'
import { getRuns } from './lib/api'
import type { RunsResponse } from './lib/api'

const usd = (n: number) => `$${n.toFixed(4)}`

/** The agent's run log: model calls and plans, with tokens, time and cost. */
export default function Activity() {
  const [data, setData] = useState<RunsResponse | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    getRuns()
      .then(setData)
      .catch(() => setFailed(true))
  }, [])

  if (failed) return <p className="error">Could not load the activity log. Please refresh.</p>
  if (!data) return <p className="muted">Loading...</p>
  const { total, kinds } = data.summary

  return (
    <div className="today">
      <section className="plan">
        <h2>Agent activity</h2>
        <div className="stats">
          <div className="tile">
            <strong>{total.runs}</strong>
            <span>runs</span>
          </div>
          <div className="tile">
            <strong>{usd(total.actualCostUsd)}</strong>
            <span>paid (free tier)</span>
          </div>
          <div className="tile">
            <strong>{usd(total.listCostUsd)}</strong>
            <span>at list price</span>
          </div>
        </div>
        <p className="muted">
          This log lists model calls, day plans, re-plans and praise. Reminders, nudges and settings changes made by
          plain rules are not listed. List prices are estimates; runs without a model call cost nothing.
        </p>
        <ul className="sessions">
          {kinds.map((k) => (
            <li key={k.kind}>
              <span>{k.kind}</span>
              <span className="muted">
                {k.runs} run(s), {k.tokens} tokens, {usd(k.listCostUsd)} at list price ({usd(k.listCostUsd / k.runs)} per
                run)
              </span>
            </li>
          ))}
        </ul>
      </section>
      <section className="plan">
        <h2>Latest runs</h2>
        {data.latest.length === 0 && <p className="muted">Nothing yet.</p>}
        <ul className="sessions">
          {data.latest.map((r) => (
            <li key={r.id}>
              <span>
                {r.kind} ({r.status})
              </span>
              <span className="muted">
                {new Date(r.createdAt).toLocaleString()}, {r.model ?? 'no model'}, {r.inputTokens + r.outputTokens}{' '}
                tokens, {(r.durationMs / 1000).toFixed(1)} s
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
