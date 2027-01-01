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

type Port = Pick<MessagePort, 'postMessage' | 'onmessage'>

/** Returns what to do with each tab's port. */
export function createHub(): (port: Port) => void {
  const tabs = new Set<Port>()
  let source: EventSource | undefined

  const join = (port: Port, url: string) => {
    // The browser gives up on a stream the server refused (signed out, or down behind a proxy).
    // A tab that comes now opens it again, and the others have missed what was sent meanwhile.
    if (source?.readyState === EventSource.CLOSED) {
      source = undefined
      for (const tab of tabs) tab.postMessage(RESYNC)
    }
    tabs.add(port)
    if (source) return
    source = new EventSource(url, { withCredentials: true })
    source.onmessage = (event: MessageEvent<string>) => {
      for (const tab of tabs) tab.postMessage(event.data)
    }
  }

  const leave = (port: Port) => {
    tabs.delete(port)
    if (tabs.size) return
    source?.close()
    source = undefined
  }

  return (port) => {
    port.onmessage = ({ data }: MessageEvent<TabMessage>) => {
      if (data.type === 'join') join(port, data.url)
      else leave(port)
    }
  }
}
