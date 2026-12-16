import { useEffect, useState } from 'react'
import { getRuns } from './lib/api'
import type { RunsResponse } from './lib/api'

const usd = (n: number) => `$${n.toFixed(4)}`

/** Everything the agent did for you: one row per run, with tokens, time and cost. */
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
    <div>
      <section className="plan">
        <h2>Agent activity</h2>
        <p>
          {total.runs} run(s), {total.tokens} tokens. Cost actually paid: {usd(total.actualCostUsd)} (free tier). Cost at
          list price: {usd(total.listCostUsd)}.
        </p>
        <p className="muted">
          List prices are estimates. Runs without a model call (re-plans, empty praise) cost nothing.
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
