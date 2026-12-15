import { useCallback, useEffect, useState } from 'react'
import { ApiError, endFocus, getCurrentPlan, getFocusToday, startFocus } from './lib/api'
import type { FocusSession, FocusToday } from './lib/api'

const PRESETS = [15, 25, 45, 60]

const clock = (ms: number) => {
  const total = Math.floor(Math.abs(ms) / 1000)
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${ms < 0 ? '+' : ''}${m}:${String(s).padStart(2, '0')}`
}

function FocusRoom({
  session,
  offset,
  taskTitle,
  busy,
  onEnd,
}: {
  session: FocusSession
  /** Server time minus this device's time, so a wrong local clock does not skew the timer. */
  offset: number
  taskTitle: string | null
  busy: boolean
  onEnd: (taskDone: boolean) => void
}) {
  const [now, setNow] = useState(() => Date.now() + offset)
  const [taskDone, setTaskDone] = useState(false)

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now() + offset), 1000)
    return () => clearInterval(t)
  }, [offset])

  const left = session.plannedMin * 60_000 - (now - Date.parse(session.startedAt))
  const over = left <= 0

  return (
    <div className="focus-room" role="dialog" aria-label="Focus Room">
      <p className="focus-label">{over ? 'Time is up. Well done.' : 'Focus Room'}</p>
      <h2 className="focus-goal">{session.goal || taskTitle || 'Focus session'}</h2>
      <div className={`focus-clock ${over ? 'over' : ''}`} aria-live="off">
        {clock(left)}
      </div>
      {taskTitle && (
        <label className="focus-check">
          <input type="checkbox" checked={taskDone} onChange={(e) => setTaskDone(e.target.checked)} />
          Task done: {taskTitle}
        </label>
      )}
      <button disabled={busy} onClick={() => onEnd(taskDone)}>
        {busy ? 'Saving...' : over ? 'Finish' : 'Stop early'}
      </button>
      <p className="muted focus-note">
        The Focus Room is a quiet timer. Blocking distracting websites needs the Amani browser
        extension, which is a separate part of the product.
      </p>
    </div>
  )
}

export default function Focus() {
  const [data, setData] = useState<FocusToday | null>(null)
  const [offset, setOffset] = useState(0)
  const [tasks, setTasks] = useState<{ id: string; title: string }[]>([])
  const [goal, setGoal] = useState('')
  const [taskId, setTaskId] = useState('')
  const [minutes, setMinutes] = useState(25)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)

  const refresh = useCallback(async () => {
    const d = await getFocusToday()
    setOffset(d.now - Date.now())
    setData(d)
  }, [])

  useEffect(() => {
    getFocusToday()
      .then((d) => {
        setOffset(d.now - Date.now())
        setData(d)
      })
      .catch(() => setLoadFailed(true))
    getCurrentPlan()
      .then((c) => {
        const seen = new Map<string, string>()
        for (const b of c.blocks ?? []) if (b.kind === 'task' && b.taskId) seen.set(b.taskId, b.title)
        setTasks([...seen].map(([id, title]) => ({ id, title })))
      })
      .catch(() => {})
  }, [])

  const fail = (err: unknown, fallback: string) =>
    setError(err instanceof ApiError && err.message !== err.code ? err.message : fallback)

  async function start() {
    setBusy(true)
    setError(null)
    try {
      await startFocus({
        plannedMin: minutes,
        goal: goal.trim() || undefined,
        taskId: taskId || undefined,
      })
      setGoal('')
      await refresh()
    } catch (err) {
      fail(err, 'Could not start the session. Please try again.')
      await refresh().catch(() => {})
    } finally {
      setBusy(false)
    }
  }

  async function end(taskDone: boolean) {
    if (!data?.active) return
    setBusy(true)
    setError(null)
    try {
      await endFocus(data.active.id, taskDone)
      await refresh()
    } catch (err) {
      fail(err, 'Could not save the session. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  if (loadFailed) return <p className="error">Could not load your focus time. Please refresh.</p>
  if (!data) return <p className="muted">Loading...</p>

  const { active } = data
  const pct = Math.min(100, Math.round((data.focusedMin / Math.max(1, data.goalMin)) * 100))
  const titleOf = (id: string | null) => tasks.find((t) => t.id === id)?.title ?? null

  return (
    <div className="today">
      {active && (
        <FocusRoom
          session={active}
          offset={offset}
          taskTitle={titleOf(active.taskId)}
          busy={busy}
          onEnd={end}
        />
      )}

      <section className="plan">
        <h2>Focus today</h2>
        <p>
          <strong>{data.focusedMin}</strong> of {data.goalMin} minutes ({pct}%)
        </p>
        <div className="progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <div style={{ width: `${pct}%` }} />
        </div>
      </section>

      <section className="plan">
        <h2>Start a focus session</h2>
        <label>
          What will you focus on? (optional)
          <input value={goal} maxLength={200} onChange={(e) => setGoal(e.target.value)} placeholder="Write the intro" />
        </label>
        {tasks.length > 0 && (
          <label>
            Task from today's plan (optional)
            <select value={taskId} onChange={(e) => setTaskId(e.target.value)}>
              <option value="">None</option>
              {tasks.map((t) => (
                <option key={t.id} value={t.id}>{t.title}</option>
              ))}
            </select>
          </label>
        )}
        <label>
          Length (minutes)
          <div className="presets">
            {PRESETS.map((m) => (
              <button
                type="button"
                key={m}
                className={minutes === m ? '' : 'secondary'}
                onClick={() => setMinutes(m)}
              >
                {m}
              </button>
            ))}
            <input
              type="number"
              min={5}
              max={240}
              value={minutes}
              onChange={(e) => setMinutes(Number(e.target.value))}
            />
          </div>
        </label>
        {error && <p role="alert" className="error">{error}</p>}
        <button disabled={busy || minutes < 5 || minutes > 240 || !Number.isInteger(minutes)} onClick={start}>
          {busy ? 'Starting...' : 'Start focus'}
        </button>
      </section>

      {data.sessions.length > 0 && (
        <section className="plan">
          <h2>Sessions today</h2>
          <ul className="sessions">
            {data.sessions.map((s) => (
              <li key={s.id}>
                <span>{s.goal || titleOf(s.taskId) || 'Focus session'}</span>
                <span className="muted">{s.actualMin ?? 0} min</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
