// Amani Focus Blocker: background service worker.
// It keeps everything in chrome.storage (the worker may sleep at any time) and applies blocking rules
// only while a focus session is active. It stores a COUNT of blocked page loads, never any address visited.

import {
  OVERRIDE_MS,
  buildRules,
  isBlocking,
  nextWake,
  originPatterns,
  isNewNudge,
  rememberNudge,
  sanitizeFocusMessage,
  sanitizeNudge,
} from './lib.js'

const ALARM = 'amani-wake'
const DEFAULTS = {
  state: { active: false, sessionId: '', endsAt: 0, sites: [] },
  overrideUntil: 0,
  count: 0, // blocked page loads in the current session
  overrides: 0, // urgent pauses used in the current session
}

const load = () => chrome.storage.local.get(DEFAULTS)

// Handle one thing at a time so counters never race when several tabs hit a blocked site together.
let queue = Promise.resolve()
const enqueue = (fn) => {
  const run = queue.then(fn, fn)
  queue = run.catch(() => {})
  return run
}

async function hasPermission(sites) {
  if (sites.length === 0) return true
  return chrome.permissions.contains({ origins: originPatterns(sites) })
}

async function sync() {
  const { state, overrideUntil } = await load()
  const now = Date.now()
  const blocking = isBlocking(state, now, overrideUntil)
  const granted = await hasPermission(state.sites)

  const existing = await chrome.declarativeNetRequest.getDynamicRules()
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: existing.map((r) => r.id),
    addRules: blocking ? buildRules(state.sites) : [],
  })

  await chrome.alarms.clear(ALARM)
  const wake = nextWake(state, now, overrideUntil)
  if (wake) chrome.alarms.create(ALARM, { when: wake + 500 })

  let text = ''
  let color = '#2e7d32'
  if (state.active && state.sites.length > 0) {
    if (!granted) [text, color] = ['!', '#c62828']
    else if (blocking) text = 'ON'
    else [text, color] = ['PAUSE', '#ef6c00']
  }
  await chrome.action.setBadgeText({ text })
  await chrome.action.setBadgeBackgroundColor({ color })
}

async function handle(msg) {
  const now = Date.now()
  switch (msg.type) {
    case 'ping':
      return { version: chrome.runtime.getManifest().version }

    case 'focus': {
      const clean = sanitizeFocusMessage(msg, now)
      if (!clean) return { ok: false }
      const cur = await load()
      const fresh = clean.sessionId !== cur.state.sessionId
      await chrome.storage.local.set({
        state: clean,
        ...(fresh ? { count: 0, overrides: 0, overrideUntil: 0 } : {}),
      })
      await sync()
      const after = await load()
      return {
        ok: true,
        granted: await hasPermission(after.state.sites),
        blocking: isBlocking(after.state, Date.now(), after.overrideUntil),
      }
    }

    case 'focus-end': {
      const cur = await load()
      const count = cur.state.sessionId === msg.sessionId ? cur.count : 0
      await chrome.storage.local.set({
        state: { ...cur.state, active: false, endsAt: 0, sites: [] },
        overrideUntil: 0,
      })
      await sync()
      return { count }
    }

    case 'blocked': {
      const cur = await load()
      const blocking = isBlocking(cur.state, now, cur.overrideUntil)
      const count = blocking ? cur.count + 1 : cur.count
      if (blocking) await chrome.storage.local.set({ count })
      return { blocking, count, sites: cur.state.sites, active: cur.state.active }
    }

    case 'override': {
      const cur = await load()
      if (!cur.state.active) return { ok: false }
      const until = now + OVERRIDE_MS
      await chrome.storage.local.set({ overrideUntil: until, overrides: cur.overrides + 1 })
      await sync()
      return { ok: true, until }
    }

    case 'status': {
      const cur = await load()
      return {
        state: cur.state,
        blocking: isBlocking(cur.state, now, cur.overrideUntil),
        overrideUntil: cur.overrideUntil,
        count: cur.count,
        overrides: cur.overrides,
        granted: await hasPermission(cur.state.sites),
      }
    }

    default:
      return { ok: false }
  }
}

// Amani reminders as desktop notifications. The web app (while an Amani tab is open) sends each unread
// reminder; we show it once. We keep the id and the tab to open when it is clicked, never the text.
async function notify(msg, sender) {
  const n = sanitizeNudge(msg)
  if (!n) return { ok: false }
  const { seenNudges, amaniTab } = await chrome.storage.local.get({ seenNudges: [], amaniTab: null })
  if (sender?.tab?.id !== undefined) {
    const origin = typeof msg.origin === 'string' && /^https?:\/\//.test(msg.origin) ? msg.origin : (amaniTab?.origin ?? '')
    await chrome.storage.local.set({ amaniTab: { tabId: sender.tab.id, windowId: sender.tab.windowId, origin } })
  }
  if (!isNewNudge(seenNudges, n.id)) return { ok: true, shown: false }
  await chrome.storage.local.set({ seenNudges: rememberNudge(seenNudges, n.id) })
  await chrome.notifications.create(`amani-${n.id}`, {
    type: 'basic',
    iconUrl: 'icon128.png',
    title: 'Amani',
    message: n.text,
  })
  return { ok: true, shown: true }
}

chrome.notifications.onClicked.addListener(async (id) => {
  chrome.notifications.clear(id)
  const { amaniTab } = await chrome.storage.local.get({ amaniTab: null })
  if (!amaniTab) return
  try {
    await chrome.tabs.update(amaniTab.tabId, { active: true })
    await chrome.windows.update(amaniTab.windowId, { focused: true })
  } catch {
    // The Amani tab was closed: open Amani again.
    if (amaniTab.origin) await chrome.tabs.create({ url: amaniTab.origin })
  }
})

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string') return false
  if (msg.type === 'nudge') {
    // Only our own content script (running on an Amani page) may send this.
    if (sender.id !== chrome.runtime.id || !sender.tab) return false
    enqueue(() => notify(msg, sender)).then(sendResponse, () => sendResponse({ ok: false }))
    return true
  }
  enqueue(() => handle(msg)).then(sendResponse, () => sendResponse({ ok: false }))
  return true // reply asynchronously
})

chrome.runtime.onInstalled.addListener(() => enqueue(sync))
chrome.runtime.onStartup.addListener(() => enqueue(sync))
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === ALARM) enqueue(sync)
})
chrome.permissions.onAdded.addListener(() => enqueue(sync))
chrome.permissions.onRemoved.addListener(() => enqueue(sync))
