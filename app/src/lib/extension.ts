/**
 * Talks to the Amani browser extension through window.postMessage.
 * A small content script, which runs only on Amani pages, relays these messages to the extension.
 * Nothing here carries a token or any personal data: only the focus state and the sites to block.
 */

import { appMessage, parseExtensionMessage } from './extension-messages'
import type { ExtensionMessage, FocusState } from './extension-messages'

export type { ExtensionMessage, FocusState }

const send = (body: Record<string, unknown>) =>
  window.postMessage(appMessage(body), window.location.origin)

export const pingExtension = () => send({ type: 'ping' })
/** Asks the extension to show a reminder as a desktop notification (it shows each id once). */
export const sendNudge = (n: { id: string; text: string }) => send({ type: 'nudge', ...n })
export const sendFocusState = (s: FocusState) => send({ type: 'focus', ...s })

/** Listens for extension messages. Returns a function that stops listening. */
export function onExtensionMessage(cb: (m: ExtensionMessage) => void): () => void {
  const handler = (e: MessageEvent) => {
    const m = parseExtensionMessage(e.data, e.origin, window.location.origin)
    if (m) cb(m)
  }
  window.addEventListener('message', handler)
  return () => window.removeEventListener('message', handler)
}

/**
 * Tells the extension the session is over and waits briefly for its blocked-attempt count.
 * Resolves to null when no extension answers, so ending a session never depends on it.
 */
export function endFocusOnExtension(sessionId: string, timeoutMs = 1500): Promise<number | null> {
  return new Promise((resolve) => {
    const stop = onExtensionMessage((m) => {
      if (m.type === 'count' && m.sessionId === sessionId) {
        clearTimeout(timer)
        stop()
        resolve(m.count)
      }
    })
    const timer = setTimeout(() => {
      stop()
      resolve(null)
    }, timeoutMs)
    send({ type: 'focus-end', sessionId })
  })
}
