import { useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError, deleteAccount, saveProfile } from './lib/api'
import { supabase } from './lib/supabase'
import type { Profile } from './lib/api'

const ROLES = [
  ['student', 'Student'],
  ['teacher', 'Teacher'],
  ['employee', 'Employee'],
  ['business_owner', 'Business owner'],
  ['freelancer', 'Freelancer'],
  ['other', 'Other'],
]

const DEFAULT_SITES = ['instagram.com', 'tiktok.com', 'snapchat.com']

export default function Onboarding({
  demo,
  initial,
  onSaved,
  onCancel,
}: {
  demo?: boolean
  initial: Profile | null
  onSaved: (p: Profile) => void
  onCancel?: () => void
}) {
  const [p, setP] = useState<Profile>(
    initial ?? {
      roleType: 'student',
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      workStart: '08:00',
      workEnd: '18:00',
      peakFocus: 'morning',
      tone: 'friendly',
      dailyFocusGoalMin: 120,
      autonomy: 'ask_first',
      blockedSites: DEFAULT_SITES,
    },
  )
  const [sitesText, setSitesText] = useState((initial?.blockedSites ?? DEFAULT_SITES).join(', '))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmText, setConfirmText] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const zones = Intl.supportedValuesOf('timeZone')
  if (!zones.includes(p.timezone)) zones.unshift(p.timezone)
  const set = <K extends keyof Profile>(k: K, v: Profile[K]) =>
    setP((prev) => ({ ...prev, [k]: v }))

  async function removeEverything() {
    setDeleting(true)
    setDeleteError(null)
    try {
      await deleteAccount()
      await supabase?.auth.signOut()
    } catch {
      setDeleteError('Could not delete your data. Nothing was removed. Please try again.')
      setDeleting(false)
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const blockedSites = sitesText.split(/[\s,;]+/).filter(Boolean)
      await saveProfile({ ...p, blockedSites })
      onSaved({ ...p, blockedSites })
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 400
          ? 'Please check your answers (work end must be after work start, the time zone must be a valid name like Africa/Addis_Ababa, and blocked sites must be real website names).'
          : 'Could not save. Please try again.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="narrow">
      <div className="page-intro">
        <h1>{initial ? 'Your profile' : 'Tell Amani about your day'}</h1>
        <p className="muted">
          This helps Amani plan around your hours and protect your focus. You can change it any time.
        </p>
      </div>
      <form onSubmit={submit}>
        <section className="panel">
          <h2>About you</h2>
          <label>
            Name
            <input
              value={p.displayName ?? ''}
              maxLength={40}
              onChange={(e) => set('displayName', e.target.value || null)}
            />
            <span className="hint">What Amani calls you in the chat.</span>
          </label>
          <label>
            I am a
            <select value={p.roleType} onChange={(e) => set('roleType', e.target.value)}>
              {ROLES.map(([v, label]) => (
                <option key={v} value={v}>{label}</option>
              ))}
            </select>
          </label>
          <label>
            Time zone
            <select value={p.timezone} onChange={(e) => set('timezone', e.target.value)}>
              {zones.map((z) => (
                <option key={z} value={z}>{z}</option>
              ))}
            </select>
            <span className="hint">Plans use this to decide what "today" is.</span>
          </label>
          <label>
            Tone for messages
            <select value={p.tone} onChange={(e) => set('tone', e.target.value)}>
              <option value="friendly">Friendly</option>
              <option value="direct">Direct</option>
              <option value="gentle">Gentle</option>
            </select>
          </label>
        </section>

        <section className="panel">
          <h2>Your day</h2>
          <div className="grid-2">
            <label>
              Work starts
              <input type="time" required value={p.workStart} onChange={(e) => set('workStart', e.target.value)} />
            </label>
            <label>
              Work ends
              <input type="time" required value={p.workEnd} onChange={(e) => set('workEnd', e.target.value)} />
            </label>
          </div>
          <label>
            Best time to focus
            <select value={p.peakFocus} onChange={(e) => set('peakFocus', e.target.value)}>
              <option value="morning">Morning</option>
              <option value="afternoon">Afternoon</option>
              <option value="evening">Evening</option>
            </select>
          </label>
          <label>
            Plan changes
            <select value={p.autonomy} onChange={(e) => set('autonomy', e.target.value)}>
              <option value="ask_first">Ask me first (recommended)</option>
              <option value="auto">Apply automatically (only when everything fits)</option>
            </select>
            <span className="hint">Anything that does not fit, or has a deadline within 24 hours, always asks you.</span>
          </label>
        </section>

        <section className="panel">
          <h2>Focus and blocking</h2>
          <label>
            Daily focus goal (minutes)
            <input
              type="number"
              min={15}
              max={720}
              step={15}
              required
              value={p.dailyFocusGoalMin}
              onChange={(e) => set('dailyFocusGoalMin', Number(e.target.value))}
            />
          </label>
          <label>
            Most nudges per day
            <input
              type="number"
              min={0}
              max={12}
              value={p.maxNudgesPerDay ?? 4}
              onChange={(e) => set('maxNudgesPerDay', Number(e.target.value))}
            />
            <span className="hint">
              Amani only nudges you during your working hours. 0 turns nudges off. Reminders you ask for always arrive.
            </span>
          </label>
          <label>
            Websites to block while you focus
            <textarea
              rows={2}
              value={sitesText}
              onChange={(e) => setSitesText(e.target.value)}
              placeholder="instagram.com, tiktok.com"
            />
            <span className="hint">
              Needs the Amani browser extension. Separate sites with commas. Leave empty to block nothing.
            </span>
          </label>
        </section>

        {error && <p role="alert" className="error">{error}</p>}
        <div className="row">
          <button type="submit" disabled={busy}>{busy ? 'Saving...' : 'Save'}</button>
          {initial && onCancel && (
            <button type="button" className="secondary" onClick={onCancel}>
              Back without saving
            </button>
          )}
        </div>
      </form>
      {initial && !demo && (
        <section className="panel">
          <h2>Delete my account and data</h2>
          <p className="muted">
            This permanently removes your account, tasks, plans, check-ins, focus sessions, remembered facts and activity log. It cannot be
            undone. Type DELETE to confirm.
          </p>
          <input value={confirmText} onChange={(e) => setConfirmText(e.target.value)} aria-label="Type DELETE to confirm" />
          {deleteError && <p role="alert" className="error">{deleteError}</p>}
          <button className="danger" disabled={confirmText !== 'DELETE' || deleting} onClick={removeEverything}>
            {deleting ? 'Deleting...' : 'Delete everything'}
          </button>
        </section>
      )}
    </main>
  )
}
