const ORIGINS = ['*://*.instagram.com/*']
const RULE_ID = 1
const status = document.getElementById('status')

async function show(extra = '') {
  const granted = await chrome.permissions.contains({ origins: ORIGINS })
  const rules = await chrome.declarativeNetRequest.getDynamicRules()
  const { count = 0 } = await chrome.storage.local.get('count')
  status.textContent =
    `Permission: ${granted ? 'granted' : 'not granted'}. ` +
    `Blocking: ${rules.length ? 'ON' : 'off'}. Blocked pages: ${count}. ${extra}`
}

document.getElementById('allow').addEventListener('click', async () => {
  try {
    const ok = await chrome.permissions.request({ origins: ORIGINS })
    await show(ok ? '' : 'You said no.')
  } catch (e) {
    await show('Error: ' + e.message)
  }
})

document.getElementById('block').addEventListener('click', async () => {
  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [RULE_ID],
      addRules: [
        {
          id: RULE_ID,
          priority: 1,
          action: { type: 'redirect', redirect: { extensionPath: '/blocked.html' } },
          condition: { requestDomains: ['instagram.com'], resourceTypes: ['main_frame'] },
        },
      ],
    })
    await show()
  } catch (e) {
    await show('Error: ' + e.message)
  }
})

document.getElementById('unblock').addEventListener('click', async () => {
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [RULE_ID] })
  await show()
})

show()
