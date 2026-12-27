import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import Avatar from './Avatar'
import type { AvatarMood } from './Avatar'
import Mark from './Mark'
import { primeSound } from './lib/alert'
import { getChat, getCurrentPlan, markNudgesRead, sendChat, sendChatAction } from './lib/api'
import type { ChatMessage, CurrentPlan, PlanCardData } from './lib/api'

/** The home screen: a conversation with Amani. Chips are quick replies; typing always works too. */
export default function Chat({
  onProfileChanged,
  onNudgesRead,
  onNavigate,
  onBack,
}: {
  onProfileChanged: () => void
  onNudgesRead?: () => void
  onNavigate?: (view: 'focus') => void
  /** Set once a profile exists: shows the header with a way back. Without it this is the setup screen. */
  onBack?: () => void
}) {
  const [messages, setMessages] = useState<ChatMessage[] | null>(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [focused, setFocused] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [current, setCurrent] = useState<CurrentPlan | null>(null)
  const bottom = useRef<HTMLDivElement>(null)

  const refreshPlan = () => getCurrentPlan().then(setCurrent).catch(() => undefined)

  useEffect(() => {
    getChat()
      .then((r) => setMessages(r.messages))
      .then(refreshPlan)
      .catch(() => setError('Could not load the conversation. Please refresh.'))
  }, [])

  // Amani can write first (reminders, check-ins). Look for new messages every 30 s while this screen is open.
  const busyRef = useRef(false)
  useEffect(() => {
    busyRef.current = busy
  }, [busy])
  useEffect(() => {
    const read = () => markNudgesRead().then(() => onNudgesRead?.()).catch(() => undefined)
    const t = setInterval(() => {
      if (busyRef.current || document.hidden) return
      getChat()
        .then((r) => {
          if (busyRef.current) return
          setMessages((old) => (old && r.messages.length === old.length && r.messages.at(-1)?.id === old.at(-1)?.id ? old : r.messages))
          void read()
        })
        .catch(() => undefined)
    }, 30_000)
    void read()
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages, busy])

  async function send(raw: string) {
    const value = raw.trim()
    if (!value || busy || !messages) return
    primeSound() // lets the "time is up" sound play if this message starts a focus session
    setBusy(true)
    setError(null)
    setText('')
    // Show the user's words at once; the server's copy replaces this one.
    const pending: ChatMessage = {
      id: `pending-${Date.now()}`,
      role: 'user',
      text: value,
      chips: [],
      mood: 'idle',
      createdAt: new Date().toISOString(),
    }
    setMessages((m) => [...(m ?? []), pending])
    try {
      const r = await sendChat(value)
      await refreshPlan()
      setMessages((m) => [...(m ?? []).filter((x) => x.id !== pending.id), ...r.messages])
      if (r.profileChanged) onProfileChanged()
      if (r.messages.some((m) => m.card?.type === 'open' && m.card.auto)) onNavigate?.('focus')
    } catch {
      setMessages((m) => (m ?? []).filter((x) => x.id !== pending.id))
      setText(value)
      setError('That did not go through, so nothing changed. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  async function act(messageId: string, action: 'approve' | 'reject' | 'why' | 'change') {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const r = await sendChatAction(messageId, action)
      await refreshPlan()
      setMessages((m) => [...(m ?? []), ...r.messages])
    } catch {
      setError('That did not go through, so nothing changed. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    void send(text)
  }

  const last = messages?.[messages.length - 1]
  const mood: AvatarMood = busy
    ? 'thinking'
    : focused || text
      ? 'listening'
      : last?.role === 'agent' && last.mood === 'happy'
        ? 'happy'
        : 'idle'
  const chips = !busy && last?.role === 'agent' ? last.chips : []

  return (
    <section className="chat" aria-label="Conversation with Amani">
      {onBack ? (
        <header className="chat-head">
          <button type="button" className="quiet" onClick={onBack} aria-label="Back to today">←</button>
          <Mark state={busy ? 'planning' : 'watching'} size={48} />
          <div>
            <h1>Amani</h1>
            <p>{busy ? 'Working on it' : 'Here'}</p>
          </div>
        </header>
      ) : (
        <div className="chat-hero">
          <Avatar mood={mood} />
        </div>
      )}
      <div className="chat-log" aria-live="polite">
        {!messages && !error && <p className="muted center">Amani is waking up...</p>}
        {messages?.map((m) => (
          <div key={m.id} className={m.role === 'agent' ? (m.nudge ? 'bubble agent nudge' : 'bubble agent') : 'bubble user'}>
            {m.nudge && <span className="nudge-tag">Amani nudge</span>}
            {m.text}
            <time className="bubble-time" dateTime={m.createdAt}>{when(m.createdAt)}</time>
            {m.card?.type === 'open' && (
              <div className="plan-actions">
                <button type="button" onClick={() => onNavigate?.(m.card && m.card.type === 'open' ? m.card.view : 'focus')}>
                  Open Focus Room
                </button>
              </div>
            )}
            {m.card?.type === 'plan' && (
              <PlanCard
                card={m.card}
                current={current}
                busy={busy}
                onAct={(a) => void act(m.id, a)}
              />
            )}
          </div>
        ))}
        {busy && (
          <div className="bubble agent typing" aria-label="Amani is typing">
            <i /><i /><i />
          </div>
        )}
        <div ref={bottom} />
      </div>
      {error && <p role="alert" className="error center">{error}</p>}
      {chips.length > 0 && (
        <div className="quick" role="group" aria-label="Quick replies">
          {chips.map((c) => (
            <button key={c} type="button" className="quick-chip" onClick={() => void send(c)}>
              {c}
            </button>
          ))}
        </div>
      )}
      <form className="chat-input" onSubmit={onSubmit}>
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder="Type to Amani..."
          aria-label="Message to Amani"
          maxLength={500}
          autoComplete="off"
          disabled={!messages}
        />
        <button type="submit" disabled={busy || !text.trim()}>Send</button>
      </form>
    </section>
  )
}

/** Time for today's messages, with the date for older ones. */
const when = (iso: string) => {
  const d = new Date(iso)
  const today = d.toDateString() === new Date().toDateString()
  return d.toLocaleString('en-GB', { ...(today ? {} : { day: 'numeric', month: 'short' }), hour: '2-digit', minute: '2-digit' })
}

const fmtTime = (iso: string, tz: string) =>
  new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz }).format(
    new Date(iso),
  )

/** The plan inside the conversation. Status comes from the live current plan, so it never shows stale buttons. */
function PlanCard({
  card,
  current,
  busy,
  onAct,
}: {
  card: PlanCardData
  current: CurrentPlan | null
  busy: boolean
  onAct: (a: 'approve' | 'reject' | 'why' | 'change') => void
}) {
  const live = current?.plan?.id === card.planId ? current.plan : null
  const status = !current ? null : live ? live.status : 'old'
  return (
    <div className="plan-card">
      <div className="plan-card-head">
        <strong>{card.day}</strong>
        <span className={`plan-status ${status ?? ''}`}>
          {status === 'proposed' ? 'Waiting for you' : status === 'approved' ? 'Approved' : status === 'old' ? 'Older plan' : ''}
        </span>
      </div>
      {card.flagged && (
        <p className="plan-flag" role="alert">Best effort: this plan has a problem I could not fully fix. Please check it.</p>
      )}
      <ul className="plan-blocks">
        {card.blocks.map((b, i) => (
          <li key={i} className={`blk ${b.kind}`}>
            <time>{fmtTime(b.startsAt, card.timezone)}-{fmtTime(b.endsAt, card.timezone)}</time> {b.title}
          </li>
        ))}
      </ul>
      {card.unscheduled.length > 0 && (
        <p className="plan-flag">
          Did not fit: {card.unscheduled.map((u) => `${u.title} (${u.remainingMin} min)`).join(', ')}
        </p>
      )}
      {status === 'proposed' && (
        <div className="plan-actions">
          <button type="button" disabled={busy} onClick={() => onAct('approve')}>Approve</button>
          {card.kind !== 'replan' && (
            <button type="button" className="secondary" disabled={busy} onClick={() => onAct('change')}>Change</button>
          )}
          <button type="button" className="secondary" disabled={busy} onClick={() => onAct('why')}>Why this?</button>
        </div>
      )}
    </div>
  )
}
