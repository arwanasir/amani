import { useState } from 'react'
import type { FormEvent } from 'react'
import Mark from './Mark'

/** Where people write to be removed. The email field stays hidden until this is set. */
const CONTACT_EMAIL: string = 'arwanasir04@gmail.com'

const PRICES = [
  ['free', 'I would only use a free plan'],
  ['2', '$2 a month'],
  ['5', '$5 a month'],
  ['10', '$10 a month'],
]

export default function Waitlist() {
  const [price, setPrice] = useState('')
  const [email, setEmail] = useState('')
  const [adult, setAdult] = useState(false)
  const [website, setWebsite] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/waitlist', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ price, email: email.trim() || undefined, adult, website: website || undefined }),
      })
      if (res.ok) setDone(true)
      else setError(res.status === 400 ? 'Please check your answers.' : 'Could not save that. Please try again later.')
    } catch {
      setError('Could not reach the server. Please try again.')
    }
    setBusy(false)
  }

  return (
    <main className="narrow auth">
      <div className="auth-card">
        <div className="brand">
          <Mark state="watching" size={64} />
          Amani
        </div>
        {done ? (
          <p role="status">Thank you. Your answer is saved.</p>
        ) : (
          <>
            <div>
              <h1>Would you use Amani?</h1>
              <p className="muted">Amani plans your day, protects your focus and re-plans when you fall behind. It is an early prototype and nothing is charged.</p>
            </div>
            <form onSubmit={submit}>
              <fieldset className="price-choices">
                <legend>What would you pay for it?</legend>
                {PRICES.map(([value, label]) => (
                  <label key={value}>
                    <input type="radio" name="price" required checked={price === value} onChange={() => setPrice(value)} />
                    {label}
                  </label>
                ))}
              </fieldset>
              {CONTACT_EMAIL && (
                <label>
                  Email (optional)
                  <input type="email" maxLength={200} autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
                </label>
              )}
              <input className="trap" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" value={website} onChange={(e) => setWebsite(e.target.value)} />
              <label className="check">
                <input type="checkbox" required checked={adult} onChange={(e) => setAdult(e.target.checked)} />
                I am 18 or older
              </label>
              <p className="muted">
                We store your choice and the date, to judge interest in Amani.
                {CONTACT_EMAIL && ' Your email, if you give it, is stored too and used only to tell you about Amani.'}
                {CONTACT_EMAIL && <> To be removed, write to <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.</>}
              </p>
              {error && <p role="alert" className="error">{error}</p>}
              <button type="submit" disabled={busy}>{busy ? 'Saving...' : 'Send'}</button>
            </form>
          </>
        )}
        <a href="/">Go to sign in</a>
      </div>
    </main>
  )
}
