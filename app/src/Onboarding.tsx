import { useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError, saveProfile } from './lib/api'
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
  initial,
  onSaved,
}: {
  initial: Profile | null
  onSaved: (p: Profile) => void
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

  const zones = Intl.supportedValuesOf('timeZone')
  if (!zones.includes(p.timezone)) zones.unshift(p.timezone)
  const set = <K extends keyof Profile>(k: K, v: Profile[K]) =>
    setP((prev) => ({ ...prev, [k]: v }))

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
    <main className="card">
      <h1>Tell Amani about your day</h1>
      <form onSubmit={submit}>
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
        </label>
        <div className="row">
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
          Tone
          <select value={p.tone} onChange={(e) => set('tone', e.target.value)}>
            <option value="friendly">Friendly</option>
            <option value="direct">Direct</option>
            <option value="gentle">Gentle</option>
          </select>
        </label>
        <label>
          Plan changes
          <select value={p.autonomy} onChange={(e) => set('autonomy', e.target.value)}>
            <option value="ask_first">Ask me first (recommended)</option>
            <option value="auto">Apply automatically</option>
          </select>
        </label>
        <label>
          Websites to block while you focus
          <textarea
            rows={2}
            value={sitesText}
            onChange={(e) => setSitesText(e.target.value)}
            placeholder="instagram.com, tiktok.com"
          />
          <span className="muted">
            Needs the Amani browser extension. Separate sites with commas. Leave empty to block nothing.
          </span>
        </label>
        {error && <p role="alert" className="error">{error}</p>}
        <button type="submit" disabled={busy}>{busy ? 'Saving...' : 'Save'}</button>
      </form>
    </main>
  )
}
