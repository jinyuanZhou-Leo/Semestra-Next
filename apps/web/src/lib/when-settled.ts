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
export function savesData(): boolean {
  const connection = (navigator as { connection?: { saveData?: boolean } }).connection
  return connection?.saveData === true
}

/**
 * Runs a preload once the page has settled (a delay, then an idle moment); returns a cancel
 * function. Not with Save-Data on: the code then loads when it is first wanted (on hover, focus
 * or click), like any code that is not preloaded.
 */
export function whenSettled(task: () => void): () => void {
  if (savesData()) return () => undefined
  let cancelIdle: (() => void) | undefined
  const timer = setTimeout(() => {
    cancelIdle = whenIdle(task)
  }, SETTLE_DELAY_MS)
  return () => {
    clearTimeout(timer)
    cancelIdle?.()
  }
}

/** Runs `task` in the next idle moment (at most `IDLE_TIMEOUT_MS` away); returns a cancel function. */
export function whenIdle(task: () => void): () => void {
  // `requestIdleCallback` is missing in older Safari: run it now.
  if (typeof requestIdleCallback !== 'function') {
    task()
    return () => undefined
  }
  const idle = requestIdleCallback(task, { timeout: IDLE_TIMEOUT_MS })
  return () => cancelIdleCallback(idle)
}
