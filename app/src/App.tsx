import { useEffect, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import './App.css'
import AuthPage from './AuthPage'
import Onboarding from './Onboarding'
import { getProfile } from './lib/api'
import type { Profile } from './lib/api'
import { supabase } from './lib/supabase'

const loading = <main className="card"><p className="muted">Loading...</p></main>

/** Shown once signed in. Remounted per user (see key in App), so state never leaks between accounts. */
function SignedIn({ session }: { session: Session }) {
  const [profile, setProfile] = useState<Profile | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  const [editing, setEditing] = useState(false)

  useEffect(() => {
    getProfile()
      .then(setProfile)
      .catch(() => setFailed(true))
      .finally(() => setLoaded(true))
  }, [])

  const signOut = () => supabase?.auth.signOut()

  if (!loaded) return loading
  if (failed) {
    return (
      <main className="card">
        <p className="error">Could not load your profile. Please refresh.</p>
        <button onClick={signOut}>Sign out</button>
      </main>
    )
  }
  if (!profile || editing) {
    return (
      <Onboarding
        initial={profile}
        onSaved={(p) => {
          setProfile(p)
          setEditing(false)
        }}
      />
    )
  }

  return (
    <main className="card">
      <h1>Welcome to Amani</h1>
      <p className="muted">Signed in as {session.user.email}</p>
      <p>
        Daily focus goal: <strong>{profile.dailyFocusGoalMin} min</strong>. Work
        hours: {profile.workStart} to {profile.workEnd}.
      </p>
      <p className="muted">Planning and focus tools arrive in the next stages.</p>
      <div className="row">
        <button onClick={() => setEditing(true)}>Edit profile</button>
        <button className="secondary" onClick={signOut}>
          Sign out
        </button>
      </div>
    </main>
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
