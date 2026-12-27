import { useState } from 'react'
import { deleteAccount } from './lib/api'
import { supabase } from './lib/supabase'

/** Sign out, or remove the account and everything stored about it. The shared demo account cannot be deleted. */
export default function Account({ demo }: { demo?: boolean }) {
  const [confirmText, setConfirmText] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function removeEverything() {
    setDeleting(true)
    setError(null)
    try {
      await deleteAccount()
      await supabase?.auth.signOut()
    } catch {
      setError('Could not delete your data. Nothing was removed. Please try again.')
      setDeleting(false)
    }
  }

  return (
    <section className="panel">
      <h2>Your account</h2>
      <div>
        <button type="button" className="secondary" onClick={() => void supabase?.auth.signOut()}>Sign out</button>
      </div>
      {!demo && (
        <details>
          <summary>Delete my data</summary>
          <p className="muted">
            This permanently removes your account, tasks, plans, check-ins, focus sessions, remembered facts and activity log. It cannot be
            undone. Type DELETE to confirm.
          </p>
          <input value={confirmText} onChange={(e) => setConfirmText(e.target.value)} aria-label="Type DELETE to confirm" />
          {error && <p role="alert" className="error">{error}</p>}
          <button type="button" className="danger" disabled={confirmText !== 'DELETE' || deleting} onClick={removeEverything}>
            {deleting ? 'Deleting...' : 'Delete everything'}
          </button>
        </details>
      )}
    </section>
  )
}
