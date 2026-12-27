import { useCallback, useEffect, useState } from 'react'
import { ApiError, endFocus, getCurrentPlan, getFocusToday, getPraise, startFocus } from './lib/api'
import { endFocusOnExtension, onExtensionMessage, pingExtension, sendFocusState } from './lib/extension'
import type { FocusSession, FocusToday, PraiseResponse } from './lib/api'
import { beep, primeSound } from './lib/alert'
import Mark from './Mark'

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
  blockedNow,
}: {
  blockingText: string
  /** Sites the extension has confirmed it is blocking right now; empty otherwise. */
  blockedNow: string[]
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
      <Mark state={over ? 'watching' : 'focusing'} size={128} />
      <p className="focus-label">{over ? 'Time is up. Well done.' : 'Focusing on'}</p>
      <h2 className="focus-goal">{session.goal || taskTitle || 'Focus session'}</h2>
      <div className={`focus-clock ${over ? 'over' : ''}`} aria-live="off">
        {clock(left)}
      </div>
      <div className="focus-actions">
        {taskTitle && (
          <label className="focus-check">
            <input type="checkbox" checked={taskDone} onChange={(e) => setTaskDone(e.target.checked)} />
            Task done
          </label>
        )}
        <button className="focus-end" disabled={busy} onClick={() => onEnd(taskDone)}>
          {busy ? 'Saving...' : over ? 'Finish' : 'Stop early'}
        </button>
      </div>
      {canAsk && (
        <button
          type="button"
          className="link"
          onClick={() => {
            primeSound()
            void Notification.requestPermission().then(() => setCanAsk(false))
          }}
        >
          Notify me when time is up
        </button>
      )}
      {blockedNow.length > 0 ? (
        <div className="focus-blocked">
          <p>Blocked until you finish</p>
          <ul>
            {blockedNow.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="focus-note">{blockingText}</p>
      )}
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
    <div className="today focus-page">
      {active && (
        <FocusRoom
          session={active}
          offset={offset}
          taskTitle={titleOf(active.taskId)}
          busy={busy}
          onEnd={end}
          blockingText={blockingText}
          blockedNow={blockingNow ? sites : []}
        />
      )}

      <header className="hero">
        <Mark state="watching" size={128} />
        <div className="hero-body">
          <h1>What are we focusing on?</h1>
          <div className="speech">
            <span className="reply-text">
              {praise ? praise.message : `You've focused ${data.focusedMin} of ${data.goalMin} minutes today.`}
            </span>
            {praise && (
              <span className="you-said">
                {praise.source === 'model' ? 'Written by the model' : praise.source === 'template' ? 'Written from a template' : 'No model used'}.
                {praise.source !== 'none' && (
                  <> Based on: {praise.facts.focusedMin} min focused of a {praise.facts.goalMin} min goal, {praise.facts.sessions} session(s), {praise.facts.tasksDone} of {praise.facts.tasksTotal} tasks done, {praise.facts.blockedAttempts} blocked.</>
                )}
              </span>
            )}
            <div className="progress" role="progressbar" aria-label="Focus goal" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
              <div style={{ width: `${pct}%` }} />
            </div>
            <button type="button" className="link" onClick={askPraise} disabled={praiseBusy}>
              {praiseBusy ? 'Thinking...' : praise ? 'Ask again' : 'How did I do today?'}
            </button>
            {praiseError && <p className="error">{praiseError}</p>}
          </div>
        </div>
      </header>

      <form
        className="focus-form"
        onSubmit={(e) => {
          e.preventDefault()
          void start()
        }}
      >
        <p className="sentence">
          Let's work on
          <select aria-label="Task from today's plan" value={taskId} onChange={(e) => setTaskId(e.target.value)}>
            <option value="">nothing in particular</option>
            {tasks.map((t) => (
              <option key={t.id} value={t.id}>{t.title}</option>
            ))}
          </select>
          for
        </p>
        <div className="rounds" role="group" aria-label="Length">
          {PRESETS.map((m) => (
            <button
              type="button"
              key={m}
              className={minutes === m ? 'round active' : 'round'}
              aria-pressed={minutes === m}
              onClick={() => setMinutes(m)}
            >
              <strong>{m}</strong>min
            </button>
          ))}
          <label className="other-min">
            or minutes
            <input type="number" min={5} max={240} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} />
          </label>
        </div>
        <label className="call-it">
          and call it
          <input value={goal} maxLength={200} onChange={(e) => setGoal(e.target.value)} placeholder="Deep reading (optional)" />
        </label>
        <p className={`blocking-note ${blockingNow ? 'on' : ''}`}>{blockingText}</p>
        {error && <p role="alert" className="error">{error}</p>}
        <button type="submit" disabled={busy || minutes < 5 || minutes > 240 || !Number.isInteger(minutes)}>
          {busy ? 'Starting...' : 'Start focus'}
        </button>
      </form>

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
