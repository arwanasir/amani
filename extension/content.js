// Runs only on Amani pages (see manifest). Relays focus-state messages from the web app to the extension.
// It forwards a fixed set of fields and nothing else, and never reads the page's content or cookies.

const ORIGIN = window.location.origin
const post = (body) => window.postMessage({ source: 'amani-extension', ...body }, ORIGIN)

async function hello() {
  const r = await chrome.runtime.sendMessage({ type: 'ping' })
  if (r && typeof r.version === 'string') post({ type: 'hello', version: r.version })
}

window.addEventListener('message', async (e) => {
  if (e.source !== window || e.origin !== ORIGIN) return
  const m = e.data
  if (!m || m.source !== 'amani-app') return
  try {
    if (m.type === 'ping') {
      await hello()
    } else if (m.type === 'focus') {
      const r = await chrome.runtime.sendMessage({
        type: 'focus',
        active: m.active,
        sessionId: m.sessionId,
        endsAt: m.endsAt,
        sites: m.sites,
      })
      // Only two yes/no facts, so the page never claims blocking that is not really on.
      if (r && typeof r.granted === 'boolean') post({ type: 'status', granted: r.granted, blocking: r.blocking === true })
    } else if (m.type === 'nudge') {
      await chrome.runtime.sendMessage({ type: 'nudge', id: m.id, text: m.text, origin: ORIGIN })
    } else if (m.type === 'focus-end' && typeof m.sessionId === 'string') {
      const r = await chrome.runtime.sendMessage({ type: 'focus-end', sessionId: m.sessionId })
      if (r && Number.isInteger(r.count)) post({ type: 'count', sessionId: m.sessionId, count: r.count })
    }
  } catch {
    // The extension was reloaded or removed while this page stayed open. The page just sees no reply.
  }
})

hello().catch(() => {})
