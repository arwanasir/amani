import { useEffect, useState } from 'react'
import { getRuns } from './lib/api'
import type { RunsResponse } from './lib/api'

const usd = (n: number) => (n === 0 ? '$0' : `$${n.toFixed(4)}`)
const tokens = (n: number) => (n === 0 ? 'No tokens' : `${n.toLocaleString('en-GB')} tokens`)
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/** Used when a row has no more exact wording of its own. */
const KINDS: Record<string, string> = {
  chat: 'Replied to you',
  intake: 'Read your tasks',
  schedule: 'Built a plan',
  replan: 'Re-planned your day',
  praise: 'Wrote your praise',
  command: 'Handled a request',
  reminder: 'Handled a reminder',
  nudge: 'Sent you a check-in',
  settings: 'Updated your settings',
  summary: 'Summed up a past day',
}
const kindLabel = (k: string) => KINDS[k] ?? k

/** The agent's run log: what it did and said, with model, tokens, time and cost. */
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
    <div className="today activity">
      <div className="page-intro">
        <h1>Activity</h1>
        <p className="muted">What I did for you, newest first.</p>
      </div>

      <div className="stats">
        <div className="tile">
          <span>Actions</span>
          <strong>{total.runs.toLocaleString('en-GB')}</strong>
        </div>
        <div className="tile">
          <span>Tokens</span>
          <strong>{total.tokens.toLocaleString('en-GB')}</strong>
        </div>
        <div className="tile">
          <span>Cost at list price</span>
          <strong>{usd(total.listCostUsd)}</strong>
          <span>Paid: {usd(total.actualCostUsd)}</span>
        </div>
      </div>

      <section className="panel">
        {data.latest.length === 0 && <p className="muted">Nothing yet.</p>}
        <ul className="log">
          {data.latest.map((r) => (
            <li key={r.id}>
              <details>
                <summary>
                  <time dateTime={r.createdAt}>{when(r.createdAt)}</time>
                  <span className="log-label">
                    {r.label ?? kindLabel(r.kind)}
                    {r.status !== 'ok' && ` (${r.status})`}
                  </span>
                  <span className="log-num">{tokens(r.inputTokens + r.outputTokens)}</span>
                  <span className="log-num">{usd(r.listCostUsd)}</span>
                </summary>
                <div className="log-more">
                  <p>
                    {r.model ?? 'No model used'}, {(r.durationMs / 1000).toFixed(1)} s
                  </p>
                  {r.tools.map((t, i) => (
                    <p key={i}>Tool: {t}</p>
                  ))}
                  {r.text && <p>{r.text}</p>}
                </div>
              </details>
            </li>
          ))}
        </ul>
      </section>

      <section className="panel">
        <details>
          <summary>Cost by type of action</summary>
          <ul className="sessions">
            {kinds.map((k) => (
              <li key={k.kind}>
                <span>{kindLabel(k.kind)}</span>
                <span className="muted">
                  {k.runs} time(s), {tokens(k.tokens)}, {usd(k.listCostUsd / k.runs)} each
                </span>
              </li>
            ))}
          </ul>
        </details>
      </section>

      <p className="muted">
        Totals cover the latest 500 entries and the list shows the latest 50. List prices are estimates. Focus sessions are on the Focus
        screen, not here.
      </p>
    </div>
  )
}
