import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import Avatar from './Avatar'
import type { AvatarMood } from './Avatar'
import { getChat, sendChat } from './lib/api'
import type { ChatMessage } from './lib/api'

/** The home screen: a conversation with Amani. Chips are quick replies; typing always works too. */
export default function Chat({ onProfileChanged }: { onProfileChanged: () => void }) {
  const [messages, setMessages] = useState<ChatMessage[] | null>(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [focused, setFocused] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const bottom = useRef<HTMLDivElement>(null)

  useEffect(() => {
    getChat()
      .then((r) => setMessages(r.messages))
      .catch(() => setError('Could not load the conversation. Please refresh.'))
  }, [])

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages, busy])

  async function send(raw: string) {
    const value = raw.trim()
    if (!value || busy || !messages) return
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
      setMessages((m) => [...(m ?? []).filter((x) => x.id !== pending.id), ...r.messages])
      if (r.profileChanged) onProfileChanged()
    } catch {
      setMessages((m) => (m ?? []).filter((x) => x.id !== pending.id))
      setText(value)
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
      <div className="chat-hero">
        <Avatar mood={mood} />
      </div>
      <div className="chat-log" aria-live="polite">
        {!messages && !error && <p className="muted center">Amani is waking up...</p>}
        {messages?.map((m) => (
          <div key={m.id} className={m.role === 'agent' ? 'bubble agent' : 'bubble user'}>
            {m.text}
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
