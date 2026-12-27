import { useState } from 'react'
import type { FormEvent } from 'react'
import { supabase } from './lib/supabase'
import Mark from './Mark'

export default function AuthPage() {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!supabase) return
    setBusy(true)
    setError(null)
    setNotice(null)
    if (mode === 'signup') {
      const { data, error } = await supabase.auth.signUp({ email, password })
      if (error) setError(error.message)
      // No session means the project still requires email confirmation.
      else if (!data.session) {
        setNotice('Account created. Check your email and click the confirmation link, then sign in.')
        setMode('signin')
      }
    } else {
      const { error } = await supabase.auth.signInWithPassword({ email, password })
      if (error) setError(error.message)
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
      <div>
        <h1>{mode === 'signup' ? 'Create your account' : 'Welcome back'}</h1>
        <p className="muted">Plan your day. Protect your focus.</p>
      </div>
      <form onSubmit={submit}>
        <label>
          Email
          <input
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        <label>
          Password
          <input
            type="password"
            required
            minLength={8}
            autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {mode === 'signup' && (
          <p className="muted">
            You must be 18 or older. Amani uses free AI services: your messages, name, tasks, schedule and the
            facts it remembers about you are sent to them, and the provider may review them and use them to improve its products. Please do not type
            anything sensitive.
          </p>
        )}
        {notice && <p role="status" className="muted">{notice}</p>}
        {error && <p role="alert" className="error">{error}</p>}
        <button type="submit" disabled={busy}>
          {busy ? 'Please wait...' : mode === 'signup' ? 'Create account' : 'Sign in'}
        </button>
      </form>
      <button
        type="button"
        className="link"
        onClick={() => setMode(mode === 'signin' ? 'signup' : 'signin')}
      >
        {mode === 'signin' ? 'New here? Create an account' : 'Have an account? Sign in'}
      </button>
      <a href="/waitlist">Would you pay for Amani? Tell us</a>
      </div>
    </main>
  )
}
