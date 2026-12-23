import { useCallback, useEffect, useState } from 'react'
import { ApiError, endFocus, getCurrentPlan, getFocusToday, getPraise, startFocus } from './lib/api'
import { endFocusOnExtension, onExtensionMessage, pingExtension, sendFocusState } from './lib/extension'
import type { FocusSession, FocusToday, PraiseResponse } from './lib/api'
import { beep, primeSound } from './lib/alert'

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
  blockingText,
}: {
  blockingText: string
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
  const [canAsk, setCanAsk] = useState(() => 'Notification' in window && Notification.permission === 'default')

  // At zero: sound, desktop notification (if allowed) and the tab title. Needs an Amani tab to be open.
  useEffect(() => {
    if (!over) return
    const title = document.title
    document.title = 'Time is up - Amani'
    beep()
    try {
      if ('Notification' in window && Notification.permission === 'granted') {
        new Notification('Amani', { body: 'Time is up. Well done.', tag: session.id })
      }
    } catch {
      // Some phones only allow notifications from a service worker; the sound and title still work.
    }
    return () => {
      document.title = title
    }
  }, [over, session.id])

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
      {canAsk && (
        <button
          type="button"
          className="secondary"
          onClick={() => {
            primeSound()
            void Notification.requestPermission().then(() => setCanAsk(false))
          }}
        >
          Notify me when time is up
        </button>
      )}
      <p className="muted focus-note">{blockingText}</p>
    </div>
  )
}

export default function Focus({ sites }: { sites: string[] }) {
  const [data, setData] = useState<FocusToday | null>(null)
  const [offset, setOffset] = useState(0)
  const [tasks, setTasks] = useState<{ id: string; title: string }[]>([])
  const [goal, setGoal] = useState('')
  const [taskId, setTaskId] = useState('')
  const [minutes, setMinutes] = useState(25)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [praise, setPraise] = useState<PraiseResponse | null>(null)
  const [praiseBusy, setPraiseBusy] = useState(false)
  const [praiseError, setPraiseError] = useState<string | null>(null)
  /** Version string once the browser extension has answered, otherwise null. */
  const [extVersion, setExtVersion] = useState<string | null>(null)
  /** What the extension says about the running session (versions before 0.2.1 never say). */
  const [extStatus, setExtStatus] = useState<{ granted: boolean; blocking: boolean } | null>(null)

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

  useEffect(() => {
    const stop = onExtensionMessage((m) => {
      if (m.type === 'hello') setExtVersion(m.version)
      if (m.type === 'status') setExtStatus({ granted: m.granted, blocking: m.blocking })
    })
    pingExtension()
    return stop
  }, [])

  // While a session runs, keep telling the extension. It stops blocking by itself if this page goes away.
  const live = data?.active ?? null
  useEffect(() => {
    if (!live) return
    const push = () => {
      const plannedEnd = Date.parse(live.startedAt) + live.plannedMin * 60_000 - offset
      sendFocusState({
        active: true,
        sessionId: live.id,
        endsAt: Math.max(plannedEnd, Date.now() + 5 * 60_000), // overtime keeps extending
        sites,
      })
    }
    push()
    const t = setInterval(push, 10_000)
    return () => clearInterval(t)
  }, [live, offset, sites])

  const fail = (err: unknown, fallback: string) =>
    setError(err instanceof ApiError && err.message !== err.code ? err.message : fallback)

  async function askPraise() {
    setPraiseBusy(true)
    setPraiseError(null)
    try {
      setPraise(await getPraise())
    } catch (e) {
      setPraiseError(e instanceof ApiError && e.status === 429 ? (e.message) : 'Could not get your praise right now. Try again later.')
    } finally {
      setPraiseBusy(false)
    }
  }

  async function start() {
    primeSound()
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
      const blocked = await endFocusOnExtension(data.active.id)
      await endFocus(data.active.id, taskDone, blocked ?? undefined)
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

  // Say "Blocking" only when the extension confirms it for the running session.
  const list = sites.join(', ')
  const blockingNow = Boolean(active && extStatus?.granted && extStatus.blocking)
  const blockingText =
    sites.length === 0
      ? 'No websites chosen to block. Add some in Settings.'
      : !extVersion
        ? 'Browser extension not detected, so no sites will be blocked. The timer works without it.'
        : !active
          ? `Browser extension connected. Sites to block during a session: ${list}. Your browser must allow them once, from the extension's icon.`
          : !extStatus
            ? `Browser extension connected, but it has not confirmed blocking. Check its icon (reload the extension if it is an older version).`
            : !extStatus.granted
              ? 'Not blocking yet: click the Amani extension icon and press Allow blocking for my sites.'
              : extStatus.blocking
                ? `Blocking now: ${list}.`
                : 'Blocking is paused right now.'

  return (
    <div className="today">
      {active && (
        <FocusRoom
          session={active}
          offset={offset}
          taskTitle={titleOf(active.taskId)}
          busy={busy}
          onEnd={end}
          blockingText={blockingText}
        />
      )}

      <section className="plan">
        <h2>Focus today</h2>
        <p className="stat">
          <strong>{data.focusedMin}</strong>
          <span>
            of {data.goalMin} minutes ({pct}%)
          </span>
        </p>
        <div className="progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <div style={{ width: `${pct}%` }} />
        </div>
      </section>

      <section className="plan">
        <h2>Start a focus session</h2>
        <p className={`pill ${blockingNow ? 'on' : ''}`}>{blockingText}</p>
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

      <section className="plan">
        <h2>Today's praise</h2>
        <button onClick={askPraise} disabled={praiseBusy}>
          {praiseBusy ? 'Thinking...' : praise ? 'Ask again' : 'Show my praise'}
        </button>
        {praiseError && <p className="error">{praiseError}</p>}
        {praise && (
          <>
            <p>{praise.message}</p>
            <p className="muted">
              {praise.source === 'model' ? 'Written by the model' : praise.source === 'template' ? 'Written from a template' : 'No model used'}.
              {praise.source !== 'none' && (
                <> Based on: {praise.facts.focusedMin} min focused of a {praise.facts.goalMin} min goal, {praise.facts.sessions} session(s), {praise.facts.tasksDone} of {praise.facts.tasksTotal} tasks done, {praise.facts.blockedAttempts} blocked.</>
              )}
            </p>
          </>
        )}
      </section>

      {data.sessions.length > 0 && (
        <section className="plan">
          <h2>Sessions today</h2>
          <ul className="sessions">
            {data.sessions.map((s) => (
              <li key={s.id}>
                <span>{s.goal || titleOf(s.taskId) || 'Focus session'}</span>
                <span className="muted">
                  {s.actualMin ?? 0} min{s.blockedAttempts > 0 ? `, ${s.blockedAttempts} blocked` : ''}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
