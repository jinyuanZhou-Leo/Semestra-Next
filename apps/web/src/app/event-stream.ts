import { RESYNC, type TabMessage } from './event-stream-hub'

/**
 * Listens to the server's live updates until the returned function is called. An account's tabs
 * share one connection (`event-stream-hub.ts`). Where the browser has no shared workers (Chrome
 * on Android), or cannot load this one, the tab has a connection of its own.
 *
 * `account` keeps the tabs of two accounts apart: after signing out and in as someone else in
 * one tab, another may still show the first account for a moment.
 */
export function openEventStream(
  url: string,
  account: string,
  onMessage: (data: string) => void,
): () => void {
  if (typeof SharedWorker === 'undefined') return openOwn(url, onMessage)

  const worker = new SharedWorker(new URL('./event-stream.worker.ts', import.meta.url), {
    type: 'module',
    name: account,
  })
  const { port } = worker
  const send = (message: TabMessage) => port.postMessage(message)
  let closeOwn: (() => void) | undefined
  worker.onerror = () => {
    closeOwn ??= openOwn(url, onMessage)
  }
  port.onmessage = (event: MessageEvent<string>) => onMessage(event.data)
  send({ type: 'join', url })

  // The worker is not told when a tab closes. A page the browser keeps for "back" is out as well;
  // once it is shown again it joins, and refetches what it missed.
  const onHide = () => send({ type: 'leave' })
  const onShow = (event: PageTransitionEvent) => {
    if (!event.persisted) return
    send({ type: 'join', url })
    onMessage(RESYNC)
  }
  window.addEventListener('pagehide', onHide)
  window.addEventListener('pageshow', onShow)
  return () => {
    window.removeEventListener('pagehide', onHide)
    window.removeEventListener('pageshow', onShow)
    worker.onerror = null
    send({ type: 'leave' })
    port.close()
    closeOwn?.()
  }
}

function openOwn(url: string, onMessage: (data: string) => void): () => void {
  const source = new EventSource(url, { withCredentials: true })
  source.onmessage = (event: MessageEvent<string>) => onMessage(event.data)
  return () => source.close()
}
