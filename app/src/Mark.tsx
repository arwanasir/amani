import { MARK_LABELS } from './lib/mark'
import type { MarkState } from './lib/mark'

/** Amani's mark. The ring and colour show what it is doing; the label says it in words. */
export default function Mark({ state }: { state: MarkState }) {
  return (
    <span className={`mark mark-${state}`} role="img" aria-label={`Amani: ${MARK_LABELS[state]}`}>
      A
    </span>
  )
}
