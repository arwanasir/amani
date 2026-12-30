import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import Mark from './Mark'
import { MARK_LABELS } from './lib/mark'
import type { MarkState } from './lib/mark'
import type { ChatMessage, HomeData } from './lib/api'
import { clockIn, localDayOf } from './lib/time'

/** What Amani is doing right now, in one line. Every sentence comes from stored data. */
function headline(data: HomeData): string {
  const tz = data.timezone
  if (data.proposal) {
    return data.proposal.isReplan ? 'I have a new plan for the rest of your day. It needs your OK.' : 'I have a plan ready. It needs your OK.'
  }
  const f = data.focus.active
  if (f) return `We're focusing until ${clockIn(Date.parse(f.startedAt) + f.plannedMin * 60_000, tz)}.`
  const w = data.watching
  if (!w) return data.blocks.length ? 'Nothing left for me to watch today.' : "Tell me what's on your plate."
  const day = localDayOf(Date.parse(w.at), tz)
  const when = `${day === data.today ? '' : `${new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: tz }).format(new Date(w.at))} `}around ${clockIn(w.at, tz)}`
  switch (w.kind) {
    case 'reminder':
      return `I'll remind you ${when}: ${w.title}`
    case 'block_start':
      return `I'll tell you ${when} that ${w.title} is starting.`
    case 'behind':
      return `I'll check on ${w.title} ${when} if you haven't focused on it.`
    case 'midday':
      return `I'll do a midday check ${when}.`
    case 'eod':
      return `I'll send your wrap-up ${when}.`
  }
}

/** Amani's words, with the actions it took ("→ ..." lines) shown as labelled items. */
function Reply({ text }: { text: string }) {
  const lines = text.split('\n')
  const said = lines.filter((l) => !l.startsWith('→ ')).join('\n').trim()
  const did = lines.filter((l) => l.startsWith('→ ')).map((l) => l.slice(2))
  return (
    <>
      {said && <p className="reply-text">{said}</p>}
      {did.map((d) => (
        <p key={d} className="reply-did">{d}</p>
      ))}
    </>
  )
}

/** The face, what it is doing, and its latest words. Smaller when a decision is waiting, so Approve stays in view. */
export function Hero({
  data,
  state,
  now,
  messages,
  busy,
  error,
  onFocus,
  onConversation,
}: {
  data: HomeData
  state: MarkState
  now: number
  messages: ChatMessage[]
  busy: boolean
  error: string | null
  onFocus: () => void
  onConversation: () => void
}) {
  const agentAt = messages.findLastIndex((m) => m.role === 'agent')
  const reply = agentAt >= 0 ? messages[agentAt] : null
  const asked = messages.slice(0, Math.max(0, agentAt)).findLast((m) => m.role === 'user')
  const lastIsUser = messages.at(-1)?.role === 'user'
  const { proposal } = data
  // The card below already lists the changes, so only the first line is repeated here.
  const repeats = proposal && reply?.card?.type === 'plan' && reply.card.planId === proposal.planId

  return (
    <header className={proposal ? 'hero compact' : 'hero'}>
      <Mark state={state} size={proposal ? 96 : 144} />
      <div className="hero-body">
        <p className="eyebrow">{MARK_LABELS[state]} · {clockIn(now, data.timezone)}</p>
        <h1>{busy ? 'Give me a moment, working on it.' : headline(data)}</h1>
        <div className="speech" aria-live="polite">
          {lastIsUser ? (
            <p className="you-said">You: {messages.at(-1)!.text}</p>
          ) : (
            <>
              {asked && <p className="you-said">You: {asked.text}</p>}
              {reply ? <Reply text={repeats ? reply.text.split('\n')[0]! : reply.text} /> : <p className="reply-text">Tell me what is on your plate today.</p>}
            </>
          )}
          {!busy && reply?.card?.type === 'open' && (
            <button type="button" className="secondary" onClick={onFocus}>Open Focus Room</button>
          )}
          {error && <p role="alert" className="error">{error}</p>}
          <button type="button" className="link" onClick={onConversation}>Open the full conversation →</button>
        </div>
      </div>
    </header>
  )
}

/** "Needs your OK": exactly what would move, and the two answers. */
export function AskCard({ data, busy, onDecide }: { data: HomeData; busy: boolean; onDecide: (action: 'approve' | 'reject') => void }) {
  const [why, setWhy] = useState<string | null>(null)
  const { proposal, timezone: tz } = data
  if (!proposal) return null
  // Shown without pressing "Why?": it is what to know before approving.
  const reality = proposal.explanation?.split('\n').find((l) => l.startsWith('Reality check:'))
  return (
    <section className="ask-card" aria-label="Needs your OK">
      <p className="eyebrow">Needs your OK</p>
      <h2>{proposal.isReplan ? 'Move these?' : 'Use this plan?'}</h2>
      {proposal.isReplan ? (
        proposal.changes.length > 0 ? (
          <ul className="changes">
            {proposal.changes.map((c, i) => (
              <li key={i}>
                <span>{c.title}</span>
                <span className="times">
                  {c.kind === 'moved' && <>{clockIn(c.from!, tz)} → <b>{clockIn(c.to!, tz)}</b></>}
                  {c.kind === 'added' && <>added at <b>{clockIn(c.to!, tz)}</b></>}
                  {c.kind === 'removed' && <b>comes off the plan</b>}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p>No task moves by more than a few minutes.</p>
        )
      ) : (
        <p>The times are in your day below. Check them first.</p>
      )}
      {reality && <p className="warning">{reality}</p>}
      {proposal.flagged && <p className="warning">Best effort: this plan has a problem I could not fully fix. Please check it.</p>}
      <div className="ask-actions">
        <button type="button" disabled={busy} onClick={() => onDecide('approve')}>Approve</button>
        <button type="button" className="secondary" disabled={busy} onClick={() => onDecide('reject')}>
          {proposal.isReplan ? 'Keep as is' : 'Drop it'}
        </button>
        {proposal.explanation && (
          <button type="button" className="link" onClick={() => setWhy(why === proposal.planId ? null : proposal.planId)}>Why?</button>
        )}
      </div>
      {why === proposal.planId && <p className="explanation">{proposal.explanation}</p>}
    </section>
  )
}

/** Focus minutes against the goal, then what Amani really did today. */
export function SideNotes({ data }: { data: HomeData }) {
  const { focus, timezone: tz, actions } = data
  const pct = Math.min(100, Math.round((focus.focusedMin / Math.max(1, focus.goalMin)) * 100))
  return (
    <aside className="side-notes">
      <section>
        <h2 className="eyebrow">Focus today</h2>
        <p className="big-number">{focus.focusedMin}</p>
        <p>of {focus.goalMin} minutes</p>
        <div className="progress" role="progressbar" aria-label="Focus goal" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <div style={{ width: `${pct}%` }} />
        </div>
      </section>
      <section className="did">
        <h2 className="eyebrow">What I did today</h2>
        {actions.length === 0 ? (
          <p className="muted">Nothing yet.</p>
        ) : (
          <ul>
            {actions.map((a, i) => (
              <li key={i}>
                <time>{clockIn(a.at, tz)}</time>
                <span>{a.label}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </aside>
  )
}

/** The box you talk to Amani through, with quick answers above it. Stays at the bottom of the screen. */
export function Composer({
  data,
  messages,
  busy,
  onSend,
}: {
  data: HomeData
  messages: ChatMessage[]
  busy: boolean
  onSend: (text: string) => Promise<boolean>
}) {
  const [text, setText] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const last = messages.at(-1)
  const chips = !busy && last?.role === 'agent' ? last.chips : []

  async function submit(value: string) {
    const clean = value.trim()
    if (!clean || busy) return
    setText('')
    if (!(await onSend(clean))) setText(clean)
  }
  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    void submit(text)
  }

  return (
    <div className="composer">
      {chips.length > 0 ? (
        <div className="quick" role="group" aria-label="Quick replies">
          {chips.map((c) => (
            <button key={c} type="button" className="quick-chip" onClick={() => void submit(c)}>{c}</button>
          ))}
        </div>
      ) : (
        data.status === 'approved' && !data.proposal && !busy && (
          <div className="quick" role="group" aria-label="Quick updates">
            <button type="button" className="quick-chip" onClick={() => void submit("I'm behind")}>I'm behind</button>
            <button type="button" className="quick-chip" onClick={() => { setText('I finished '); input.current?.focus() }}>I finished something</button>
          </div>
        )
      )}
      <form className="command" onSubmit={onSubmit}>
        <input
          ref={input}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={data.blocks.length ? 'Tell me what changed' : "What's on your plate?"}
          aria-label="Message to Amani"
          maxLength={500}
          autoComplete="off"
        />
        <button type="submit" disabled={busy || !text.trim()}>Send</button>
      </form>
    </div>
  )
}
