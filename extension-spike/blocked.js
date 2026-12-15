chrome.storage.local.get('count').then(({ count = 0 }) => chrome.storage.local.set({ count: count + 1 }))
