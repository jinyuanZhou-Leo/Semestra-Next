/**
 * The one connection for live updates that an account's tabs share (M00 §4.7). It runs in a
 * `SharedWorker` (`event-stream.worker.ts`); each tab joins it with a port (`event-stream.ts`)
 * and gets every message the server sends, as the text it came in.
 *
 * Shared because over plain `http://` a browser opens at most six connections to a server for all
 * tabs together: with one stream in each, the seventh tab never loaded and the others got no
 * answers either.
 */

/** What a tab sends over its port. */
export type TabMessage = { type: 'join'; url: string } | { type: 'leave' }

export const RESYNC = JSON.stringify({ type: 'core.resync', data: {} })

/** How long until a stream the server refused is asked for again. */
export const REOPEN_MS = 10_000

/**
 * A connection for live updates that stays open until the returned function is called. The
 * browser reconnects by itself after a network failure, and the server then sends what was
 * missed; but it gives up on a stream the server refused (signed out, or restarting behind a
 * proxy). That one is asked for again until it opens, and then everything is refetched.
 */
export function openSource(url: string, onMessage: (data: string) => void): () => void {
  let source: EventSource
  let timer: ReturnType<typeof setTimeout> | undefined
  const open = (again: boolean) => {
    source = new EventSource(url, { withCredentials: true })
    source.onmessage = (event: MessageEvent<string>) => onMessage(event.data)
    source.onopen = () => {
      if (again) onMessage(RESYNC)
      again = false
    }
    source.onerror = () => {
      if (source.readyState === EventSource.CLOSED) timer = setTimeout(() => open(true), REOPEN_MS)
    }
  }
  open(false)
  return () => {
    clearTimeout(timer)
    source.close()
  }
}

type Port = Pick<MessagePort, 'postMessage' | 'onmessage'>

/** Returns what to do with each tab's port. */
export function createHub(): (port: Port) => void {
  const tabs = new Set<Port>()
  let close: (() => void) | undefined

  const join = (port: Port, url: string) => {
    tabs.add(port)
    close ??= openSource(url, (data) => {
      for (const tab of tabs) tab.postMessage(data)
    })
  }

  const leave = (port: Port) => {
    tabs.delete(port)
    if (tabs.size) return
    close?.()
    close = undefined
  }

  return (port) => {
    port.onmessage = ({ data }: MessageEvent<TabMessage>) => {
      if (data.type === 'join') join(port, data.url)
      else leave(port)
    }
  }
}
