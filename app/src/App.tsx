import { useEffect, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import './App.css'
import AuthPage from './AuthPage'
import Activity from './Activity'
import Focus from './Focus'
import Chat from './Chat'
import Settings from './Settings'
import { getFocusToday, getProfile, getUnreadNudges, resetDemo } from './lib/api'
import type { Profile } from './lib/api'
import { sendNudge } from './lib/extension'
import { supabase } from './lib/supabase'

const loading = <main className="narrow"><p className="muted">Loading...</p></main>

type View = 'chat' | 'focus' | 'settings' | 'activity'
const TABS: [View, string][] = [
  ['chat', 'Chat'],
  ['focus', 'Focus'],
  ['settings', 'Settings'],
  ['activity', 'Activity'],
]

/** Shown once signed in. Remounted per user (see key in App), so state never leaks between accounts. */
function SignedIn({ session }: { session: Session }) {
  const [profile, setProfile] = useState<Profile | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  const [view, setView] = useState<View>('chat')
  const [unread, setUnread] = useState(0)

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

  // Badge on the Chat tab when Amani wrote first and the chat is not open.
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
          <span className="brand-mark" aria-hidden="true">A</span>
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
      {profile && (
      <nav className="tabs" aria-label="Main">
        {TABS.map(([id, label]) => (
          <button
            key={id}
            className={view === id ? 'tab active' : 'tab'}
            aria-current={view === id ? 'page' : undefined}
            onClick={() => setView(id)}
          >
            {label}
            {id === 'chat' && unread > 0 && view !== 'chat' && (
              <span className="badge" aria-label={`${unread} new from Amani`}>{unread}</span>
            )}
          </button>
        ))}
      </nav>
      )}
      <main className={view === 'chat' || !profile ? 'page page-chat' : 'page'}>
        {!profile || view === 'chat' ? (
          <Chat
            onProfileChanged={() => void refreshProfile()}
            onNudgesRead={() => setUnread(0)}
            onNavigate={(v) => setView(v)}
          />
        ) : view === 'focus' ? (
          <Focus sites={profile.blockedSites} />
        ) : view === 'activity' ? (
          <Activity />
        ) : (
          <Settings demo={demo} profile={profile} onSaved={setProfile} onDone={() => setView('chat')} />
        )}
      </main>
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
