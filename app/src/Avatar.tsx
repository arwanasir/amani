import Mark from './Mark'
import type { MarkState } from './lib/mark'

export type AvatarMood = 'idle' | 'listening' | 'thinking' | 'happy'

const STATES: Record<AvatarMood, MarkState> = { idle: 'watching', listening: 'watching', thinking: 'planning', happy: 'watching' }

/** The face at the top of the conversation. */
export default function Avatar({ mood, size = 96 }: { mood: AvatarMood; size?: number }) {
  return <Mark state={STATES[mood]} size={size} />
}
