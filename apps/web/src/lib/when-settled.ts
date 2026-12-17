/**
 * How long after start a preload waits: an idle main thread says nothing about the network,
 * and the first page's code and data load in these first moments. Like the command palette.
 */
const SETTLE_DELAY_MS = 2000
/** Longest wait for an idle moment after that before preloading anyway. */
const IDLE_TIMEOUT_MS = 5000

/**
 * Whether the user asked the browser to save data (Save-Data: `navigator.connection.saveData`,
 * which only Chromium has; elsewhere this is false).
 */
function savesData(): boolean {
  const connection = (navigator as { connection?: { saveData?: boolean } }).connection
  return connection?.saveData === true
}

/**
 * Runs a preload once the page has settled (a delay, then an idle moment, see `whenIdle`);
 * returns a cancel function.
 */
export function whenSettled(task: () => void): () => void {
  let cancelIdle: (() => void) | undefined
  const timer = setTimeout(() => {
    cancelIdle = whenIdle(task)
  }, SETTLE_DELAY_MS)
  return () => {
    clearTimeout(timer)
    cancelIdle?.()
  }
}

/**
 * Runs a preload in the next idle moment (at most `IDLE_TIMEOUT_MS` away); returns a cancel
 * function. Not with Save-Data on: the code then loads when it is first wanted (on hover, focus
 * or click), like any code that is not preloaded. Every idle preload goes through here (or
 * `whenSettled`), so this is the one place that checks it; a preload the user starts (hover,
 * holding Cmd/Ctrl) is not idle and is not governed by it.
 */
export function whenIdle(task: () => void): () => void {
  if (savesData()) return () => undefined
  // `requestIdleCallback` is missing in older Safari: run it now.
  if (typeof requestIdleCallback !== 'function') {
    task()
    return () => undefined
  }
  const idle = requestIdleCallback(task, { timeout: IDLE_TIMEOUT_MS })
  return () => cancelIdleCallback(idle)
}

/**
 * Runs rendering work in the next idle moment (at most `IDLE_TIMEOUT_MS` away); returns a cancel
 * function. For content that has to be on the page eventually (a long conversation's earlier
 * messages, so find in page reaches them), not a preload: Save-Data does not stop it. What the
 * content itself loads still loads: images in it are lazy, but a Sem answer's diagram loads its
 * renderer (Mermaid) when it renders. Without `requestIdleCallback` (older
 * Safari) it runs in a timeout, so work split into batches still runs one batch at a time.
 */
export function whenIdleToRender(task: () => void): () => void {
  if (typeof requestIdleCallback !== 'function') {
    const timer = setTimeout(task, 1)
    return () => clearTimeout(timer)
  }
  const idle = requestIdleCallback(task, { timeout: IDLE_TIMEOUT_MS })
  return () => cancelIdleCallback(idle)
}
