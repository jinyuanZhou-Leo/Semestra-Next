/** Whole days until `expiresAt`, rounded up; 0 or less once it passed, null if it does not end. */
export function daysLeft(expiresAt: string | undefined, now = Date.now()): number | null {
  const at = Date.parse(expiresAt ?? '')
  return Number.isNaN(at) ? null : Math.ceil((at - now) / 86_400_000)
}
