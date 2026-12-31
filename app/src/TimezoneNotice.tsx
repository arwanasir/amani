import { useState } from 'react'
import { saveTimezone } from './lib/api'
import type { Profile } from './lib/api'
import { zoneMismatch } from './lib/zone'

/** Asks before changing anything: the user may be keeping their home time on purpose. */
export default function TimezoneNotice({ profile }: { profile: Profile }) {
  const [found] = useState(() =>
    zoneMismatch(profile.timezone, Intl.DateTimeFormat().resolvedOptions().timeZone, Date.now()),
  )
  const key = found && `keep-zone:${found.saved}:${found.device}`
  const [kept, setKept] = useState(() => key !== null && sessionStorage.getItem(key) === '1')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  if (!found || !key || kept || found.saved !== profile.timezone) return null

  const useDevice = () => {
    setBusy(true)
    setFailed(false)
    saveTimezone(found.device)
      .then(() => window.location.reload()) // every screen shows times, so start them all again
      .catch(() => {
        setBusy(false)
        setFailed(true)
      })
  }

  return (
    <div className="demo-banner" role="alert">
      <span>
        <strong>Check the time.</strong> This device says {found.deviceTime} ({found.device}), but your plans use{' '}
        {found.savedTime} ({found.saved}).{failed && ' That did not save. Please try again.'}
      </span>
      <span className="banner-actions">
        <button type="button" disabled={busy} onClick={useDevice}>
          {busy ? 'Saving...' : "Use this device's time"}
        </button>
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => {
            sessionStorage.setItem(key, '1')
            setKept(true)
          }}
        >
          Keep {found.savedTime}
        </button>
      </span>
    </div>
  )
}
