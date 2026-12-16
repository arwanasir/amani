import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError, decidePlan, getCurrentPlan, planDay, sendCheckIn } from './lib/api'
import type { Block, CheckInStatus, CurrentPlan, Profile } from './lib/api'

const KIND_LABEL = { task: 'Focus', break: 'Break', commitment: 'Fixed' } as const

function timeRange(b: Block, tz: string) {
  const f = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: tz,
  })
  return `${f.format(new Date(b.startsAt))} to ${f.format(new Date(b.endsAt))}`
}

/** The daily screen: describe your day, review the proposed plan, approve or reject it. */
export default function Today({ profile }: { profile: Profile }) {
  const [current, setCurrent] = useState<CurrentPlan | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [doneIds, setDoneIds] = useState<string[]>([])

  useEffect(() => {
    getCurrentPlan()
      .then(setCurrent)
      .catch(() => setLoadFailed(true))
  }, [])

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const r = await planDay(text)
      if ('outOfScope' in r) {
        setNotice(r.outOfScope.message)
      } else if ('noTasks' in r) {
        setNotice(r.message)
      } else {
        const auto = r.plan.status === 'approved'
        setCurrent({ day: r.plan.day, plan: r.plan, blocks: r.blocks, unscheduled: r.unscheduled, hasApproved: auto })
        if (auto) setNotice('Your plan was applied automatically because everything fits.')
        else if (profile.autonomy === 'auto')
          setNotice('Not applied automatically: something did not fit or needs your decision. Please review and approve it.')
        setText('')
      }
    } catch (err) {
      setError(
        err instanceof ApiError && err.message !== err.code
          ? err.message
          : 'Something went wrong. Nothing was changed. Please try again.',
      )
    } finally {
      setBusy(false)
    }
  }

  async function decide(action: 'approve' | 'reject') {
    if (!current?.plan) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await decidePlan(current.plan.id, action)
      const fresh = await getCurrentPlan()
      setCurrent(fresh)
    } catch {
      setError('Could not save your decision. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  async function checkIn(status: CheckInStatus) {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const r = await sendCheckIn(status, doneIds)
      setDoneIds([])
      setCurrent(await getCurrentPlan())
      if (!r.replan) setNotice('Noted. Keep going, you are on track.')
      else if (r.replan.autoApplied) setNotice('Your plan was updated automatically. See what changed below.')
      else setNotice('I made a new proposal for the rest of the day. Review it below.')
    } catch (err) {
      setError(
        err instanceof ApiError && err.message !== err.code
          ? err.message
          : 'Could not save your check-in. Nothing was changed.',
      )
    } finally {
      setBusy(false)
    }
  }

  if (loadFailed) return <p className="error">Could not load today's plan. Please refresh.</p>
  if (!current) return <p className="muted">Loading...</p>

  const plan = current.plan
  const approved = plan?.status === 'approved'
  const taskBlocks = new Map<string, string>()
  for (const b of current.blocks ?? []) if (b.taskId) taskBlocks.set(b.taskId, b.title)

  return (
    <div className="today">
      {plan && (
        <section className="plan">
          <div className="plan-head">
            <h2>Plan for {current.day}</h2>
            <span className={`badge ${approved ? 'ok' : 'pending'}`}>
              {approved
                ? 'Approved'
                : current.hasApproved
                  ? 'New proposal: needs your approval'
                  : 'Proposed: needs your approval'}
            </span>
          </div>

          {plan.flagged && (
            <p className="warning">
              This plan needs your decision before you approve it. Read the notes below.
            </p>
          )}

          <ol className="timeline">
            {(current.blocks ?? []).map((b, i) => (
              <li key={i} className={`block ${b.kind}`}>
                <span className="when">{timeRange(b, profile.timezone)}</span>
                <span className="what">{b.title}</span>
                <span className="tag">{KIND_LABEL[b.kind]}</span>
              </li>
            ))}
          </ol>

          {(current.unscheduled ?? []).length > 0 && (
            <div className="warning">
              <strong>Not fully scheduled:</strong>
              <ul>
                {current.unscheduled!.map((u) => (
                  <li key={u.taskId}>
                    {u.title}: {u.remainingMin} min left
                  </li>
                ))}
              </ul>
            </div>
          )}

          {plan.explanation && <p className="explanation">{plan.explanation}</p>}

          {!approved && (
            <div className="row">
              <button disabled={busy} onClick={() => decide('approve')}>
                Approve plan
              </button>
              <button className="secondary" disabled={busy} onClick={() => decide('reject')}>
                Reject
              </button>
            </div>
          )}
          {approved && (
            <p className="muted">
              Plan approved. If the day changes, check in below and I will propose an update.
            </p>
          )}

          {approved && (
            <div className="checkin">
              <h3>How is it going?</h3>
              {taskBlocks.size > 0 && (
                <div className="days">
                  {[...taskBlocks].map(([id, title]) => (
                    <label key={id} className="day">
                      <input
                        type="checkbox"
                        checked={doneIds.includes(id)}
                        onChange={() =>
                          setDoneIds((prev) =>
                            prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
                          )
                        }
                      />
                      Done: {title}
                    </label>
                  ))}
                </div>
              )}
              <div className="chips">
                <button disabled={busy} className="secondary" onClick={() => checkIn('on_track')}>
                  On track
                </button>
                <button disabled={busy} className="secondary" onClick={() => checkIn('behind')}>
                  I'm behind
                </button>
                <button disabled={busy} className="secondary" onClick={() => checkIn('done_early')}>
                  Done early
                </button>
                <button disabled={busy} className="secondary" onClick={() => checkIn('skipped')}>
                  I skipped a block
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {!current.hasApproved && (
        <form className="panel" onSubmit={submit}>
          <label>
            {plan ? 'Not right? Describe your day again' : 'Describe your day in your own words'}
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={2000}
              rows={5}
              placeholder="Finish my physics report (2 hours, due Friday), email my advisor, gym at 6pm..."
              required
            />
          </label>
          <button disabled={busy || text.trim() === ''}>
            {busy ? 'Planning...' : plan ? 'Make a new plan' : 'Plan my day'}
          </button>
        </form>
      )}

      {notice && <p className="notice">{notice}</p>}
      {error && <p className="error">{error}</p>}
    </div>
  )
}
