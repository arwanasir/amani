import { OVERRIDE_MS, originPatterns } from './lib.js'

const $ = (id) => document.getElementById(id)
const ask = (type) => chrome.runtime.sendMessage({ type })

async function render() {
  const s = await ask('status')
  const { state } = s
  const status = $('status')
  status.className = ''
  $('allow').hidden = true
  $('pause').hidden = true

  if (!state.active) {
    status.textContent = 'No focus session running. Start one in the Amani Focus tab.'
    $('sites').textContent = ''
    $('counts').textContent = ''
    return
  }
  $('sites').textContent = state.sites.length
    ? `Sites: ${state.sites.join(', ')}`
    : 'No sites chosen. Add them in your Amani Settings.'
  $('counts').textContent = `Blocked attempts: ${s.count}. Urgent pauses used: ${s.overrides}.`

  if (state.sites.length === 0) {
    status.textContent = 'A session is running, but there is nothing to block.'
  } else if (!s.granted) {
    status.textContent = 'Blocking is off: the browser has not allowed these sites yet.'
    status.className = 'warn'
    $('allow').hidden = false
  } else if (s.blocking) {
    status.textContent = 'Blocking is ON.'
    $('pause').hidden = false
  } else if (s.overrideUntil > Date.now()) {
    const mins = Math.ceil((s.overrideUntil - Date.now()) / 60_000)
    status.textContent = `Paused for about ${mins} more minute(s).`
  } else {
    status.textContent = 'The session is over, so blocking has stopped.'
  }
}

$('allow').addEventListener('click', async () => {
  const s = await ask('status')
  await chrome.permissions.request({ origins: originPatterns(s.state.sites) })
  await render()
})

$('pause').addEventListener('click', async () => {
  await ask('override')
  await render()
})

$('pause').textContent = `Urgent: pause blocking for ${OVERRIDE_MS / 60_000} min`
render().catch(() => {
  $('status').textContent = 'Could not read the extension state. Try reloading the extension.'
})
