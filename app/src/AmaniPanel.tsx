import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import Mark from './Mark'
import { MARK_LABELS } from './lib/mark'
import type { MarkState } from './lib/mark'
import type { ChatMessage, HomeData } from './lib/api'
import { clockIn, localDayOf } from './lib/time'

/** What Amani is doing right now, in one line. Every sentence comes from stored data. */
function statusLine(data: HomeData): string {
  const tz = data.timezone
  if (data.proposal) return 'I need your OK before anything changes.'
  const f = data.focus.active
  if (f) return `Focus session running until ${clockIn(Date.parse(f.startedAt) + f.plannedMin * 60_000, tz)}.`
  const w = data.watching
  if (!w) {
    return data.blocks.length
      ? 'Nothing left for me to watch today.'
      : 'Tell me your day and I will plan it.'
  }
  const day = localDayOf(Date.parse(w.at), tz)
  const when = `${day === data.today ? '' : `${new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: tz }).format(new Date(w.at))} `}around ${clockIn(w.at, tz)}`
  switch (w.kind) {
    case 'reminder':
      return `I will remind you ${when}: ${w.title}`
    case 'block_start':
      return `I will tell you ${when} that "${w.title}" is starting.`
    case 'behind':
      return `I will check on "${w.title}" ${when} if I see no focus session.`
    case 'midday':
      return `I will do a midday check ${when}.`
    case 'eod':
      return `I will send your wrap-up ${when}.`
  }
}

function changeText(c: NonNullable<HomeData['proposal']>['changes'][number], tz: string) {
  if (c.kind === 'moved') return `${clockIn(c.from!, tz)} → ${clockIn(c.to!, tz)}`
  if (c.kind === 'added') return `added at ${clockIn(c.to!, tz)}`
  return 'comes off the plan'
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

export default function AmaniPanel({
  data,
  messages,
  busy,
  error,
  onSend,
  onDecide,
  onFocus,
  onConversation,
}: {
  data: HomeData
  messages: ChatMessage[]
  busy: boolean
  error: string | null
  onSend: (text: string) => Promise<boolean>
  onDecide: (action: 'approve' | 'reject') => void
  onFocus: () => void
  onConversation: () => void
}) {
  const [text, setText] = useState('')
  const [why, setWhy] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)

  const agentAt = messages.findLastIndex((m) => m.role === 'agent')
  const reply = agentAt >= 0 ? messages[agentAt] : null
  const asked = messages.slice(0, Math.max(0, agentAt)).findLast((m) => m.role === 'user')
  const lastIsUser = messages.at(-1)?.role === 'user'
  const chips = !busy && !lastIsUser ? (reply?.chips ?? []) : []
  const { proposal, timezone: tz } = data
  const state: MarkState = busy ? 'planning' : proposal ? 'needs' : data.focus.active ? 'focusing' : data.watching ? 'watching' : 'idle'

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
    <aside className="agent-panel" aria-label="Amani">
      <header className="agent-head">
        <Mark state={state} />
        <div>
          <p className="agent-state">{MARK_LABELS[state]}</p>
          <p className="agent-line">{busy ? 'Working on what you said.' : statusLine(data)}</p>
        </div>
      </header>

      {proposal && (
        <section className="ask-card" aria-label="Needs your OK">
          <h2>{proposal.isReplan ? 'Change the rest of your day?' : 'Use this plan?'}</h2>
          {proposal.isReplan ? (
            proposal.changes.length > 0 ? (
              <ul className="changes">
                {proposal.changes.map((c, i) => (
                  <li key={i}>
                    <span>{c.title}</span>
                    <span>{changeText(c, tz)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p>No task moves by more than a few minutes.</p>
            )
          ) : (
            <p>The plan is shown in your day. Check the times first.</p>
          )}
          {proposal.flagged && <p className="warning">Best effort: this plan has a problem I could not fully fix. Please check it.</p>}
          <div className="ask-actions">
            <button type="button" disabled={busy} onClick={() => onDecide('approve')}>Approve</button>
            <button type="button" className="secondary" disabled={busy} onClick={() => onDecide('reject')}>
              {proposal.isReplan ? 'Keep as is' : 'Drop it'}
            </button>
            {proposal.explanation && (
              <button type="button" className="link" onClick={() => setWhy(why === proposal.planId ? null : proposal.planId)}>
                Why?
              </button>
            )}
          </div>
          {why === proposal.planId && <p className="explanation">{proposal.explanation}</p>}
        </section>
      )}

      <section className="say" aria-live="polite">
        {asked && <p className="you-said">You: {asked.text}</p>}
        {reply ? (
          // The card above already lists the changes, so only the headline is repeated here.
          <Reply text={proposal && reply.card?.type === 'plan' && reply.card.planId === proposal.planId ? reply.text.split('\n')[0]! : reply.text} />
        ) : (
          <p className="reply-text">Tell me what is on your plate today.</p>
        )}
        {lastIsUser && <p className="you-said">You: {messages.at(-1)!.text}</p>}
        {busy && <p className="muted">Working on it...</p>}
        {!busy && reply?.card?.type === 'open' && (
          <button type="button" className="secondary" onClick={onFocus}>Open Focus Room</button>
        )}
        {error && <p role="alert" className="error">{error}</p>}
        {chips.length > 0 && (
          <div className="quick" role="group" aria-label="Quick replies">
            {chips.map((c) => (
              <button key={c} type="button" className="quick-chip" onClick={() => void submit(c)}>{c}</button>
            ))}
          </div>
        )}
        {chips.length === 0 && data.status === 'approved' && !proposal && !busy && (
          <div className="quick" role="group" aria-label="Quick updates">
            <button type="button" className="quick-chip" onClick={() => void submit("I'm behind")}>I'm behind</button>
            <button type="button" className="quick-chip" onClick={() => { setText('I finished '); input.current?.focus() }}>I finished something</button>
          </div>
        )}
        <form className="command" onSubmit={onSubmit}>
          <input
            ref={input}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={data.blocks.length ? 'Tell Amani what changed' : 'What is on your plate?'}
            aria-label="Message to Amani"
            maxLength={500}
            autoComplete="off"
          />
          <button type="submit" disabled={busy || !text.trim()}>Send</button>
        </form>
        <button type="button" className="link" onClick={onConversation}>Show conversation</button>
      </section>

      <section className="did" aria-label="What I did today">
        <h2>What I did today</h2>
        {data.actions.length === 0 ? (
          <p className="muted">Nothing yet.</p>
        ) : (
          <ul>
            {data.actions.map((a, i) => (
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
