/** Pure message helpers (no browser globals), so they can be unit tested. */

export const APP = 'amani-app'
export const EXT = 'amani-extension'

export type FocusState = {
  active: boolean
  sessionId: string
  /** Block until this moment (ms, this device's clock). The extension also adds a short grace period. */
  endsAt: number
  sites: string[]
}

export type ExtensionMessage =
  | { type: 'hello'; version: string }
  | { type: 'count'; sessionId: string; count: number }
  | { type: 'status'; granted: boolean; blocking: boolean }

/** Window message shape sent to the extension. */
export const appMessage = (body: Record<string, unknown>) => ({ source: APP, ...body })

/** Extension messages only count when they come from this very page. Returns null for anything else. */
export function parseExtensionMessage(
  data: unknown,
  origin: string,
  pageOrigin: string,
): ExtensionMessage | null {
  if (origin !== pageOrigin || typeof data !== 'object' || data === null) return null
  const m = data as Record<string, unknown>
  if (m.source !== EXT) return null
  if (m.type === 'hello' && typeof m.version === 'string') return { type: 'hello', version: m.version }
  if (m.type === 'status' && typeof m.granted === 'boolean' && typeof m.blocking === 'boolean') {
    return { type: 'status', granted: m.granted, blocking: m.blocking }
  }
  if (
    m.type === 'count' &&
    typeof m.sessionId === 'string' &&
    typeof m.count === 'number' &&
    Number.isInteger(m.count) &&
    m.count >= 0
  ) {
    return { type: 'count', sessionId: m.sessionId, count: m.count }
  }
  return null
}
