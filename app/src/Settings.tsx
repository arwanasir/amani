import Account from './Account'
import Commitments from './Commitments'
import Memory from './Memory'
import Onboarding from './Onboarding'
import type { Profile } from './lib/api'

/** Editing only. Amani collects all of this by chat; this is where you correct it. */
export default function Settings({
  demo,
  profile,
  onSaved,
  onDone,
}: {
  demo?: boolean
  profile: Profile
  onSaved: (p: Profile) => void
  onDone: () => void
}) {
  return (
    <div className="settings">
      <Onboarding initial={profile} onSaved={onSaved} onCancel={onDone} />
      <Commitments />
      <Memory />
      <Account demo={demo} />
    </div>
  )
}
