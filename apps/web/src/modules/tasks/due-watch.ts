/**
 * The least wait before reading the tasks again, so a clock that runs ahead of the server's does
 * not read them in a loop: they are asked for again a moment later.
 */
export const MIN_RETRY_MS = 3000

/**
 * How long (ms) until the tasks are next read again, from the `next_change_at` of what is loaded
 * (the backend says when its answer changes by itself); null when nothing is loaded.
 */
export function waitForDueChange(nextChanges: readonly string[], now: number): number | null {
  if (nextChanges.length === 0) return null
  const at = Math.min(...nextChanges.map((iso) => Date.parse(iso)))
  return Math.max(at - now, MIN_RETRY_MS)
}
