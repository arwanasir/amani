export type AvatarMood = 'idle' | 'listening' | 'thinking' | 'happy'

/**
 * Amani's face. Pure SVG and CSS (no video, no 3D). The mood only changes the eyes, mouth
 * and a little motion, so it stays light on a phone.
 */
export default function Avatar({ mood, size = 96 }: { mood: AvatarMood; size?: number }) {
  const eyeY = mood === 'thinking' ? 43 : 46
  const eyeX = mood === 'thinking' ? 2 : 0
  return (
    <div className={`avatar avatar-${mood}`} style={{ width: size, height: size }} role="img" aria-label={`Amani is ${mood}`}>
      <svg viewBox="0 0 100 100" width={size} height={size}>
        <defs>
          <radialGradient id="av-face" cx="35%" cy="28%" r="85%">
            <stop offset="0" stopColor="#5fd0c3" />
            <stop offset="0.6" stopColor="#14a396" />
            <stop offset="1" stopColor="#0f766e" />
          </radialGradient>
        </defs>
        <circle className="av-ring" cx="50" cy="50" r="46" fill="none" stroke="#14a396" strokeWidth="2" opacity="0.35" />
        <circle cx="50" cy="50" r="40" fill="url(#av-face)" />
        <ellipse cx="38" cy="30" rx="14" ry="8" fill="#fff" opacity="0.18" />
        <g className="av-eyes" fill="#0b3b37">
          {mood === 'happy' ? (
            <g fill="none" stroke="#0b3b37" strokeWidth="3.4" strokeLinecap="round">
              <path d="M31 48 Q37 40 43 48" />
              <path d="M57 48 Q63 40 69 48" />
            </g>
          ) : (
            <g>
              <ellipse className="av-eye" cx={38 + eyeX} cy={eyeY} rx="4.2" ry={mood === 'listening' ? 6.2 : 5} />
              <ellipse className="av-eye" cx={62 + eyeX} cy={eyeY} rx="4.2" ry={mood === 'listening' ? 6.2 : 5} />
            </g>
          )}
        </g>
        {mood === 'happy' ? (
          <path d="M36 61 Q50 76 64 61" fill="none" stroke="#0b3b37" strokeWidth="3.4" strokeLinecap="round" />
        ) : mood === 'thinking' ? (
          <ellipse cx="54" cy="66" rx="5" ry="3.4" fill="#0b3b37" opacity="0.85" />
        ) : (
          <path d="M40 64 Q50 70 60 64" fill="none" stroke="#0b3b37" strokeWidth="3.2" strokeLinecap="round" />
        )}
        <circle cx="29" cy="60" r="5" fill="#ff9d8a" opacity={mood === 'happy' ? 0.55 : 0.25} />
        <circle cx="71" cy="60" r="5" fill="#ff9d8a" opacity={mood === 'happy' ? 0.55 : 0.25} />
      </svg>
      {mood === 'thinking' && (
        <span className="av-dots" aria-hidden="true">
          <i /><i /><i />
        </span>
      )}
    </div>
  )
}
