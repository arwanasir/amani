import { useEffect, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import './App.css'
import AuthPage from './AuthPage'
import Activity from './Activity'
import Focus from './Focus'
import Chat from './Chat'
import Settings from './Settings'
import Today from './Today'
import { getProfile, getUnreadNudges } from './lib/api'
import type { Profile } from './lib/api'
import { sendNudge } from './lib/extension'
import { supabase } from './lib/supabase'

const loading = <main className="narrow"><p className="muted">Loading...</p></main>

type View = 'chat' | 'today' | 'focus' | 'settings' | 'activity'
// "Plan" is the old planning screen. It stays until planning works inside the chat (next stage).
const TABS: [View, string][] = [
  ['chat', 'Chat'],
  ['today', 'Plan'],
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
          <Chat onProfileChanged={() => void refreshProfile()} onNudgesRead={() => setUnread(0)} />
        ) : view === 'today' ? (
          <Today profile={profile} />
        ) : view === 'focus' ? (
          <Focus sites={profile.blockedSites} />
        ) : view === 'activity' ? (
          <Activity />
        ) : (
          <Settings profile={profile} onSaved={setProfile} onDone={() => setView('chat')} />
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
