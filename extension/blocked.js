import { OVERRIDE_MS, normalizeDomain } from './lib.js'

const params = new URLSearchParams(window.location.search)
const site = normalizeDomain(params.get('site') ?? '')
const $ = (id) => document.getElementById(id)

async function main() {
  // Every load of this page while blocking is one blocked attempt. Only the number is kept.
  const r = await chrome.runtime.sendMessage({ type: 'blocked' })
  const listed = Boolean(site && r && Array.isArray(r.sites) && r.sites.includes(site))

  if (!r || !r.blocking) {
    $('title').textContent = 'Blocking is not active right now.'
    $('site-line').textContent = site && listed ? `You can open ${site} again.` : ''
    $('count-line').textContent = ''
    $('urgent-box').hidden = true
    return
  }

  $('site-line').textContent = site
    ? `${site} is blocked during your focus session.`
    : 'This site is blocked during your focus session.'
  $('count-line').textContent = `Blocked attempts this session: ${r.count}`

  $('urgent').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'override' })
    $('title').textContent = `Blocking paused for ${OVERRIDE_MS / 60_000} minutes.`
    $('urgent-box').hidden = true
    // Only go to a site that is on the user's list, so a crafted link cannot send you elsewhere.
    if (listed) {
      $('site-line').textContent = `Taking you to ${site}...`
      setTimeout(() => window.location.replace(`https://${site}/`), 400)
    }
  })
}

main().catch(() => {
  $('title').textContent = 'Amani could not check the focus state.'
})
