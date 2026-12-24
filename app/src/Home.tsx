import { useCallback, useEffect, useRef, useState } from 'react'
import { AskCard, Composer, Hero, SideNotes } from './AmaniPanel'
import Timeline from './Timeline'
import { primeSound } from './lib/alert'
import { ApiError, decidePlan, getChat, getHome, markNudgesRead, sendChat, sendChatAction, startFocus } from './lib/api'
import type { ChatMessage, HomeData } from './lib/api'
import type { MarkState } from './lib/mark'

/** The home screen: what Amani is doing, anything it needs from you, then your day. */
export default function Home({
  onProfileChanged,
  onNudgesRead,
  onFocus,
  onConversation,
  onMood,
}: {
  onProfileChanged: () => void
  onNudgesRead: () => void
  onFocus: () => void
  onConversation: () => void
  /** Tells the side menu which face to show. */
  onMood: (mood: MarkState) => void
}) {
  const [data, setData] = useState<HomeData | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [offset, setOffset] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const busyRef = useRef(false)

  const refresh = useCallback(
    () =>
      // Chat first: opening it may add Amani's greeting, which the panel shows.
      getChat().then((chat) =>
        getHome().then((home) => {
          setMessages(chat.messages)
          setData(home)
          setOffset(home.now - Date.now())
          setNow(home.now)
        }),
      ),
    [],
  )

  // Load, then look again every 30 s: Amani can write first, and the day moves on.
  useEffect(() => {
    const read = () => markNudgesRead().then(onNudgesRead).catch(() => undefined)
    refresh()
      .then(read)
      .catch(() => setLoadFailed(true))
    const t = setInterval(() => {
      if (busyRef.current || document.hidden) return
      refresh().then(read).catch(() => undefined)
    }, 30_000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now() + offset), 15_000)
    return () => clearInterval(t)
  }, [offset])

  const mood: MarkState = busy ? 'planning' : data?.proposal ? 'needs' : data?.focus.active ? 'focusing' : data?.watching ? 'watching' : 'idle'
  useEffect(() => {
    onMood(mood)
  }, [mood, onMood])

  /** Runs one change, then reloads so the screen shows what was really saved. */
  async function run(work: () => Promise<void>): Promise<boolean> {
    if (busyRef.current) return false
    busyRef.current = true
    setBusy(true)
    setError(null)
    try {
      await work()
      await refresh().catch(() => setError('Saved, but the screen could not reload. Please refresh.'))
      return true
    } catch (e) {
      setError(e instanceof ApiError && e.message !== e.code ? e.message : 'That did not go through, so nothing changed. Please try again.')
      return false
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const send = (text: string) => {
    primeSound() // lets the "time is up" sound play if this message starts a focus session
    // Show the user's words at once; the server's copy replaces this one.
    setMessages((m) => [...m, { id: `pending-${Date.now()}`, role: 'user', text, chips: [], mood: 'idle', createdAt: new Date().toISOString() }])
    return run(async () => {
      const r = await sendChat(text)
      if (r.profileChanged) onProfileChanged()
      if (r.messages.some((m) => m.card?.type === 'open' && m.card.auto)) onFocus()
    }).then((ok) => {
      if (!ok) setMessages((m) => m.filter((x) => !x.id.startsWith('pending-')))
      return ok
    })
  }

  const decide = (action: 'approve' | 'reject') => {
    const planId = data?.proposal?.planId
    if (!planId) return
    // Deciding through the chat card keeps the conversation in step; plans made elsewhere have no card.
    const card = messages.findLast((m) => m.card?.type === 'plan' && m.card.planId === planId)
    void run(async () => {
      if (card) await sendChatAction(card.id, action)
      else await decidePlan(planId, action)
    })
  }

  const start = (block: HomeData['blocks'][number], minutes: number) => {
    primeSound()
    void run(async () => {
      await startFocus({ plannedMin: Math.min(240, Math.max(5, minutes)), goal: block.title.slice(0, 200), taskId: block.taskId ?? undefined })
      onFocus()
    })
  }

  if (loadFailed) return <p className="error">Could not load your day. Please refresh.</p>
  if (!data) return <p className="muted">Loading your day...</p>

  return (
    <div className="today">
      <Hero data={data} state={mood} now={now} messages={messages} busy={busy} error={error} onFocus={onFocus} onConversation={onConversation} />
      <AskCard data={data} busy={busy} onDecide={decide} />
      <div className="today-grid">
        <Timeline data={data} now={now} busy={busy} onStart={start} />
        <SideNotes data={data} />
      </div>
      <Composer data={data} messages={messages} busy={busy} onSend={send} />
    </div>
  )
}
