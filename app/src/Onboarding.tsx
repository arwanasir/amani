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
  onCancel,
}: {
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
  const [sites, setSites] = useState<string[]>(initial?.blockedSites ?? DEFAULT_SITES)
  const [newSite, setNewSite] = useState('')
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const zones = Intl.supportedValuesOf('timeZone')
  if (!zones.includes(p.timezone)) zones.unshift(p.timezone)
  const set = <K extends keyof Profile>(k: K, v: Profile[K]) =>
    setP((prev) => ({ ...prev, [k]: v }))

  const split = (t: string) => t.split(/[\s,;]+/).filter(Boolean)
  const addSite = () => {
    setSites((prev) => [...new Set([...prev, ...split(newSite.toLowerCase())])])
    setNewSite('')
    setSaved(false)
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      // A website still typed in the box counts too, so it is not lost.
      const blockedSites = [...new Set([...sites, ...split(newSite.toLowerCase())])]
      await saveProfile({ ...p, blockedSites })
      onSaved({ ...p, blockedSites })
      setSites(blockedSites)
      setNewSite('')
      setSaved(true)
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

  const nudges = p.maxNudgesPerDay ?? 4

  return (
    <>
      <div className="page-intro">
        <h1>Settings</h1>
        <p className="muted">How I work for you. Change anything, press Save, and I'll follow it from then on.</p>
      </div>
      <form onSubmit={submit} onChange={() => setSaved(false)}>
        <section className="panel">
          <h2>Profile</h2>
          <div className="fields">
            <label>
              Name
              <input value={p.displayName ?? ''} maxLength={40} onChange={(e) => set('displayName', e.target.value || null)} />
            </label>
            <label>
              Role
              <select value={p.roleType} onChange={(e) => set('roleType', e.target.value)}>
                {ROLES.map(([v, label]) => (
                  <option key={v} value={v}>{label}</option>
                ))}
              </select>
            </label>
            <label>
              Amani's tone
              <select value={p.tone} onChange={(e) => set('tone', e.target.value)}>
                <option value="friendly">Friendly</option>
                <option value="direct">Direct</option>
                <option value="gentle">Gentle</option>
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
          </div>
        </section>

        <section className="panel">
          <h2>Work hours</h2>
          <div className="fields">
            <label>
              Day starts
              <input type="time" required value={p.workStart} onChange={(e) => set('workStart', e.target.value)} />
            </label>
            <label>
              Day ends
              <input type="time" required value={p.workEnd} onChange={(e) => set('workEnd', e.target.value)} />
            </label>
            <label>
              Best focus time
              <select value={p.peakFocus ?? 'morning'} onChange={(e) => set('peakFocus', e.target.value)}>
                <option value="morning">Morning</option>
                <option value="afternoon">Afternoon</option>
                <option value="evening">Evening</option>
              </select>
            </label>
            <label>
              Daily focus goal (minutes)
              <input type="number" min={15} max={720} step={15} required value={p.dailyFocusGoalMin} onChange={(e) => set('dailyFocusGoalMin', Number(e.target.value))} />
            </label>
          </div>
        </section>

        <section className="panel">
          <h2>Sites to block</h2>
          <p className="muted">Blocked only while a focus session is running, and only with the Amani browser extension installed.</p>
          {sites.length > 0 && (
            <ul className="site-pills">
              {sites.map((site) => (
                <li key={site}>
                  {site}
                  <button
                    type="button"
                    aria-label={`Remove ${site}`}
                    onClick={() => {
                      setSites((prev) => prev.filter((x) => x !== site))
                      setSaved(false)
                    }}
                  >
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="add-site">
            <input
              value={newSite}
              onChange={(e) => setNewSite(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return
                e.preventDefault()
                addSite()
              }}
              placeholder="news.example.com"
              aria-label="Website to block"
            />
            <button type="button" className="secondary" onClick={addSite} disabled={!newSite.trim()}>Add</button>
          </div>
        </section>

        <fieldset className="panel">
          <legend>When I want to change your plan</legend>
          {[
            ['ask_first', 'Ask me first', 'I show you what would move and wait for your OK.'],
            ['auto', 'Do it automatically', 'I apply it when everything fits. Anything that does not fit, or is due within 24 hours, still asks you.'],
          ].map(([value, title, text]) => (
            <label key={value} className="choice">
              <input type="radio" name="autonomy" checked={p.autonomy === value} onChange={() => set('autonomy', value)} />
              <span>
                <strong>{title}</strong>
                {text}
              </span>
            </label>
          ))}
        </fieldset>

        <section className="panel">
          <h2>Reminders per day</h2>
          <div className="stepper">
            <button type="button" className="secondary" aria-label="Fewer" disabled={nudges <= 0} onClick={() => { set('maxNudgesPerDay', nudges - 1); setSaved(false) }}>−</button>
            <output>{nudges}</output>
            <button type="button" className="secondary" aria-label="More" disabled={nudges >= 12} onClick={() => { set('maxNudgesPerDay', nudges + 1); setSaved(false) }}>+</button>
            <p className="muted">check-ins at most, in your working hours. 0 turns them off. Reminders you ask for always arrive.</p>
          </div>
        </section>

        <section className="panel">
          <h2>Water reminders</h2>
          <div className="fields">
            <label>
              Remind me to drink water
              <select value={p.waterEveryMin ?? 0} onChange={(e) => set('waterEveryMin', Number(e.target.value))}>
                <option value={0}>Off</option>
                <option value={60}>Every 60 minutes</option>
                <option value={90}>Every 90 minutes</option>
                <option value={120}>Every 2 hours</option>
              </select>
            </label>
          </div>
          <p className="muted">Shown in the app during your working hours. They don't count against your reminders per day.</p>
        </section>

        {error && <p role="alert" className="error">{error}</p>}
        <div className="save-row">
          <button type="submit" disabled={busy}>{busy ? 'Saving...' : 'Save'}</button>
          {saved && <span role="status" className="muted">Saved.</span>}
          {onCancel && (
            <button type="button" className="link" onClick={onCancel}>Back to today</button>
          )}
        </div>
      </form>
    </>
  )
}
