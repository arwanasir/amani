export type MarkState = 'idle' | 'watching' | 'planning' | 'focusing' | 'needs'

export const MARK_LABELS: Record<MarkState, string> = {
  idle: 'Ready',
  watching: 'Watching',
  planning: 'Working on it',
  focusing: 'Focusing',
  needs: 'Needs you',
}
