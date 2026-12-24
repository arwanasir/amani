import { useId } from 'react'
import { MARK_LABELS } from './lib/mark'
import type { MarkState } from './lib/mark'

const BODY = 'M60 13c23 0 43 17 45 43 2 28-18 51-45 51S13 84 15 56c2-26 22-43 45-43z'
const INK = 'var(--amani-ink)'
const line = { fill: 'none', stroke: INK, strokeLinecap: 'round' as const }

/** Open eyes with a highlight; `ry` sets how wide they are. */
function Eyes({ rx = 5, ry = 7 }: { rx?: number; ry?: number }) {
  return (
    <>
      <g className="face-blink" fill={INK}>
        <ellipse cx="45" cy="58" rx={rx} ry={ry} />
        <ellipse cx="75" cy="58" rx={rx} ry={ry} />
      </g>
      <g fill="var(--amani-light)">
        <circle cx="46.8" cy={58 - ry * 0.4} r="1.5" />
        <circle cx="76.8" cy={58 - ry * 0.4} r="1.5" />
      </g>
    </>
  )
}

/** The expression for each state. */
function Expression({ state }: { state: MarkState }) {
  switch (state) {
    case 'idle': // resting: eyes closed
      return (
        <>
          <g {...line} strokeWidth="3.2">
            <path d="M38 59q7 6 14 0" />
            <path d="M68 59q7 6 14 0" />
          </g>
          <path d="M53 77q7 5 14 0" {...line} strokeWidth="3" />
        </>
      )
    case 'needs':
      return (
        <>
          <Eyes rx={5.5} ry={8.5} />
          <g {...line} strokeWidth="2.4">
            <path d="M38 42q7-5 13-1" />
            <path d="M82 42q-7-5-13-1" />
          </g>
          <ellipse cx="60" cy="79" rx="3.2" ry="3.8" fill={INK} />
        </>
      )
    case 'focusing':
      return (
        <>
          <Eyes rx={5.5} ry={4} />
          <g {...line} strokeWidth="2.8">
            <path d="M37 48l14 3" />
            <path d="M83 48l-14 3" />
          </g>
          <path d="M54 78h12" {...line} strokeWidth="3" />
        </>
      )
    default: // watching, planning
      return (
        <>
          <g transform={state === 'planning' ? 'translate(2 -4)' : 'translate(3 0)'}>
            <Eyes />
          </g>
          <path d="M53 77q7 6 14 0" {...line} strokeWidth="3" />
        </>
      )
  }
}

/** Amani's face. The expression shows what it is doing; the label says it in words. */
export default function Mark({ state, size = 48 }: { state: MarkState; size?: number }) {
  const gradient = useId()
  return (
    <span className={`face face-${state}`} style={{ width: size, height: size }} role="img" aria-label={`Amani: ${MARK_LABELS[state]}`}>
      <span className="face-halo" aria-hidden="true" />
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <defs>
          <radialGradient id={gradient} cx="38%" cy="28%" r="85%">
            <stop offset="0%" stopColor="var(--amani-light)" />
            <stop offset="55%" stopColor="var(--amani)" />
            <stop offset="100%" stopColor="var(--amani-deep)" />
          </radialGradient>
        </defs>
        {state === 'focusing' && <circle className="face-ring" cx="60" cy="60" r="57" fill="none" stroke="var(--amani)" strokeWidth="2.5" />}
        {state === 'planning' && <circle className="face-orbit" cx="60" cy="60" r="57" fill="none" stroke="var(--amani-deep)" strokeWidth="4" strokeLinecap="round" strokeDasharray="2 30" />}
        <g className="face-body">
          <path d={BODY} fill={`url(#${gradient})`} />
          <circle cx="31" cy="71" r="6" fill="var(--amani-deep)" opacity="0.28" />
          <circle cx="89" cy="71" r="6" fill="var(--amani-deep)" opacity="0.28" />
          <Expression state={state} />
        </g>
        {state === 'needs' && (
          <g className="face-ask">
            <circle cx="98" cy="26" r="13" fill="var(--accent)" />
            <text x="98" y="32" textAnchor="middle" fontSize="18" fontWeight="700" fill="#fff">?</text>
          </g>
        )}
      </svg>
    </span>
  )
}
