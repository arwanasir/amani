export const GRACE_MS: number
export const OVERRIDE_MS: number
export const MAX_SITES: number
export const MAX_LEAD_MS: number

export type FocusState = { active: boolean; sessionId: string; endsAt: number; sites: string[] }
export type Rule = {
  id: number
  priority: number
  action: { type: 'redirect'; redirect: { extensionPath: string } }
  condition: { requestDomains: string[]; resourceTypes: string[] }
}

export function normalizeDomain(input: unknown): string | null
export function normalizeDomains(list: unknown): string[]
export function sanitizeFocusMessage(msg: unknown, now: number): FocusState | null
export function blockingUntil(state: FocusState): number
export function isBlocking(state: FocusState, now: number, overrideUntil: number): boolean
export function nextWake(state: FocusState, now: number, overrideUntil: number): number | null
export function buildRules(domains: string[]): Rule[]
export function originPatterns(domains: string[]): string[]
export function isBlockedSite(state: FocusState, site: string): boolean

export const MAX_SEEN_NUDGES: number
export const MAX_NUDGE_CHARS: number
export function sanitizeNudge(msg: unknown): { id: string; text: string } | null
export function isNewNudge(seen: unknown, id: string): boolean
export function rememberNudge(seen: unknown, id: string): string[]
