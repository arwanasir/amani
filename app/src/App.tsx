import { useEffect, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import './App.css'
import AuthPage from './AuthPage'
import Activity from './Activity'
import Focus from './Focus'
import Chat from './Chat'
import Home from './Home'
import Mark from './Mark'
import PastDays from './PastDays'
import Settings from './Settings'
import TimezoneNotice from './TimezoneNotice'
import { getFocusToday, getProfile, getUnreadNudges, resetDemo } from './lib/api'
import type { Profile } from './lib/api'
import { sendNudge } from './lib/extension'
import { MARK_LABELS } from './lib/mark'
import type { MarkState } from './lib/mark'
import { supabase } from './lib/supabase'

const loading = <main className="narrow"><p className="muted">Loading...</p></main>

/** "conversation" is the full message history, opened from the Today screen. */
type View = 'today' | 'conversation' | 'focus' | 'past' | 'settings' | 'activity'
/** Rail items with their 24px line icons. */
const TABS: [View, string, string][] = [
  ['today', 'Today', 'M4 6h16v14H4zM4 10h16M8 3v5M16 3v5'],
  ['focus', 'Focus', 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z'],
  ['past', 'Past days', 'M5 4h13v16H5zM9 4v16M12 9h3M12 13h3'],
  ['activity', 'Activity', 'M3 12h4l3-7 4 14 3-7h4'],
  ['settings', 'Settings', 'M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4'],
]

/** Shown once signed in. Remounted per user (see key in App), so state never leaks between accounts. */
function SignedIn({ session }: { session: Session }) {
  const [profile, setProfile] = useState<Profile | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  const [view, setView] = useState<View>('today')
  const [unread, setUnread] = useState(0)
  const [mood, setMood] = useState<MarkState>('watching')

  useEffect(() => {
    getProfile()
      .then(setProfile)
      .catch(() => setFailed(true))
      .finally(() => setLoaded(true))
  }, [])

  // A session that is still running (after a reload) reopens the Focus Room.
  useEffect(() => {
    getFocusToday()
      .then((f) => {
        if (f.active) setView('focus')
      })
      .catch(() => undefined) // no profile yet, or offline
  }, [])

  // Badge on the Today item when Amani wrote first and that screen is not open.
  useEffect(() => {
    // Also runs while this tab is in the background: that is exactly when a desktop notification helps.
    const check = () =>
      getUnreadNudges()
        .then((r) => {
          setUnread(r.count)
          // Only when this tab is in the background: if you are looking at Amani, you see it already.
          if (document.hidden) for (const n of r.items ?? []) sendNudge(n) // the extension shows each once
        })
        .catch(() => undefined)
    void check()
    const t = setInterval(() => void check(), 60_000)
    return () => clearInterval(t)
  }, [])

  const signOut = () => supabase?.auth.signOut()

  // Set by the project owner on the judges' account; the user cannot change it.
  const demo = session.user.app_metadata?.demo === true
  const [resetting, setResetting] = useState(false)
  const reset = () => {
    if (!window.confirm('Reset the demo data? Everything in this demo account is replaced with fresh sample data.')) return
    setResetting(true)
    resetDemo()
      .then(() => window.location.reload())
      .catch(() => {
        setResetting(false)
        window.alert('The reset did not finish. Please try again.')
      })
  }

  if (!loaded) return loading
  if (failed) {
    return (
      <main className="narrow">
        <p className="error">Could not load your profile. Please refresh.</p>
        <button onClick={signOut}>Sign out</button>
      </main>
    )
  }
  // Chat is also the onboarding: until a profile exists it is the only screen.
  const refreshProfile = () => getProfile().then(setProfile).catch(() => setFailed(true))

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <Mark state={profile ? mood : 'watching'} size={40} />
          Amani
        </div>
        <div className="user-actions">
          <span className="user-email">{session.user.email}</span>
          <button className="quiet" onClick={signOut}>
            Sign out
          </button>
        </div>
      </header>
      {demo && (
        <div className="demo-banner" role="note">
          <span><strong>Sample data.</strong> This is a shared demo account; nothing in it is about a real person.</span>
          <button type="button" className="secondary" disabled={resetting} onClick={reset}>
            {resetting ? 'Resetting...' : 'Reset demo data'}
          </button>
        </div>
      )}
      {profile && <TimezoneNotice profile={profile} />}
      <div className={profile ? 'frame' : 'frame solo'}>
        {profile && (
          <nav className="rail" aria-label="Main">
            {TABS.map(([id, label, icon]) => (
              <button
                key={id}
                className={view === id || (id === 'today' && view === 'conversation') ? 'rail-item active' : 'rail-item'}
                aria-current={view === id ? 'page' : undefined}
                onClick={() => setView(id)}
              >
                <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d={icon} /></svg>
                <span>{label}</span>
                {id === 'today' && unread > 0 && view !== 'today' && (
                  <span className="badge" aria-label={`${unread} new from Amani`}>{unread}</span>
                )}
              </button>
            ))}
            <p className="rail-now">
              <span>Amani right now</span>
              {MARK_LABELS[mood]}
            </p>
          </nav>
        )}
        <main className={!profile || view === 'conversation' ? 'page page-chat' : view === 'today' ? 'page page-today' : 'page page-narrow'}>
          {!profile || view === 'conversation' ? (
            <Chat
              onProfileChanged={() => void refreshProfile()}
              onNudgesRead={() => setUnread(0)}
              onNavigate={(v) => setView(v)}
              onBack={profile ? () => setView('today') : undefined}
            />
          ) : view === 'today' ? (
            <Home
              onProfileChanged={() => void refreshProfile()}
              onNudgesRead={() => setUnread(0)}
              onFocus={() => setView('focus')}
              onConversation={() => setView('conversation')}
              onMood={setMood}
            />
          ) : view === 'focus' ? (
            <Focus sites={profile.blockedSites} />
          ) : view === 'past' ? (
            <PastDays />
          ) : view === 'activity' ? (
            <Activity />
          ) : (
            <Settings demo={demo} profile={profile} onSaved={setProfile} onDone={() => setView('today')} />
          )}
        </main>
      </div>
    </div>
  )
}

function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    if (!supabase) return
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setReady(true)
    })
    const { data } = supabase.auth.onAuthStateChange((_event, s) => setSession(s))
    return () => data.subscription.unsubscribe()
  }, [])

  if (!supabase) {
    return (
      <main className="card">
        <h1>Amani</h1>
        <p className="error">
          This build has no Supabase settings (VITE_SUPABASE_URL and
          VITE_SUPABASE_PUBLISHABLE_KEY).
        </p>
      </main>
    )
  }
  if (!ready) return loading
  if (!session) return <AuthPage />
  return <SignedIn key={session.user.id} session={session} />
}

export default App
