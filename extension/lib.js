// Pure logic for the Amani extension. No browser APIs in this file, so it is unit tested from app/tests.

/** Blocking continues this long after the planned end, in case the Amani tab is closed. */
export const GRACE_MS = 15 * 60_000
/** How long the "urgent" button pauses blocking. */
export const OVERRIDE_MS = 15 * 60_000
export const MAX_SITES = 30
/** A session can never ask us to block for longer than this from now. */
export const MAX_LEAD_MS = 13 * 3_600_000

/**
 * Turns "https://www.Instagram.com/reels" into "instagram.com", or null if it is not a website name.
 * Same rules as the server (app/worker/domains.ts); a test keeps the two in step.
 */
export function normalizeDomain(input) {
  if (typeof input !== 'string') return null
  let s = input.trim().toLowerCase()
  if (!s) return null
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
  s = s.split(/[/?#]/)[0] ?? ''
  s = s.replace(/^[^@]*@/, '')
  s = s.replace(/:\d+$/, '')
  s = s.replace(/^www\./, '')
  s = s.replace(/\.$/, '')
  if (s.length < 4 || s.length > 253) return null
  const labels = s.split('.')
  if (labels.length < 2) return null
  if (!labels.every((l) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l))) return null
  if (!/^[a-z]{2,}$/.test(labels[labels.length - 1])) return null
  return s
}

/** Valid, de-duplicated domains only (junk is dropped), at most MAX_SITES. */
export function normalizeDomains(list) {
  if (!Array.isArray(list)) return []
  const out = []
  for (const raw of list) {
    const d = normalizeDomain(raw)
    if (d && !out.includes(d)) out.push(d)
    if (out.length >= MAX_SITES) break
  }
  return out
}

/**
 * Checks a focus-state message from the web app and returns a clean state, or null if it is malformed.
 * Never trusts the message: sizes and times are clamped.
 */
export function sanitizeFocusMessage(msg, now) {
  if (!msg || typeof msg !== 'object') return null
  if (typeof msg.active !== 'boolean') return null
  if (typeof msg.sessionId !== 'string' || msg.sessionId.length < 1 || msg.sessionId.length > 64) return null
  if (!msg.active) return { active: false, sessionId: msg.sessionId, endsAt: 0, sites: [] }
  if (typeof msg.endsAt !== 'number' || !Number.isFinite(msg.endsAt)) return null
  return {
    active: true,
    sessionId: msg.sessionId,
    endsAt: Math.min(msg.endsAt, now + MAX_LEAD_MS),
    sites: normalizeDomains(msg.sites),
  }
}

/** Moment after which a session stops blocking on its own. */
export const blockingUntil = (state) => state.endsAt + GRACE_MS

/** True when sites should be blocked right now. */
export function isBlocking(state, now, overrideUntil) {
  return (
    state.active === true &&
    state.sites.length > 0 &&
    now < blockingUntil(state) &&
    now >= overrideUntil
  )
}

/** Next moment the rules must be re-evaluated (end of blocking or end of an urgent pause), or null. */
export function nextWake(state, now, overrideUntil) {
  if (!state.active) return null
  const times = [blockingUntil(state), overrideUntil].filter((t) => t > now)
  return times.length ? Math.min(...times) : null
}

/** One redirect rule per site, for top-level page loads only. */
export function buildRules(domains) {
  return domains.map((d, i) => ({
    id: i + 1,
    priority: 1,
    action: { type: 'redirect', redirect: { extensionPath: `/blocked.html?site=${encodeURIComponent(d)}` } },
    condition: { requestDomains: [d], resourceTypes: ['main_frame'] },
  }))
}

/** Browser permission patterns covering each domain and its subdomains. */
export const originPatterns = (domains) => domains.map((d) => `*://*.${d}/*`)

/** Amani's reminders shown as desktop notifications. Never more than this many ids are remembered. */
export const MAX_SEEN_NUDGES = 50
export const MAX_NUDGE_CHARS = 200

/** Checks a nudge sent by the web app. Returns {id, text} with a safe length, or null if malformed. */
export function sanitizeNudge(msg) {
  if (!msg || typeof msg !== 'object') return null
  if (typeof msg.id !== 'string' || msg.id.length < 1 || msg.id.length > 64) return null
  if (typeof msg.text !== 'string') return null
  const text = msg.text.replace(/\s+/g, ' ').trim().slice(0, MAX_NUDGE_CHARS)
  if (!text) return null
  return { id: msg.id, text }
}

/** Each nudge is shown once: true if this id has not been shown yet. */
export const isNewNudge = (seen, id) => Array.isArray(seen) && !seen.includes(id)

/** Adds an id to the remembered list, keeping only the newest MAX_SEEN_NUDGES. */
export const rememberNudge = (seen, id) => [...(Array.isArray(seen) ? seen : []), id].slice(-MAX_SEEN_NUDGES)

/** Only an unlisted-site check: the override button may only take you to a site that is in the list. */
export const isBlockedSite = (state, site) => normalizeDomain(site) !== null && state.sites.includes(normalizeDomain(site))
