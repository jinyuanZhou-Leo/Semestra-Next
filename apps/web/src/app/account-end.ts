// What a module holds in memory for the signed-in account ends with it: when this page signs out,
// or another account signs in on it. Modules register here, so that signing in knows none of them.

const listeners = new Set<() => void>()

/** Runs `end` whenever the account on this page ends. Registered once, by the module itself. */
export function onAccountEnd(end: () => void): void {
  listeners.add(end)
}

export function endAccount(): void {
  for (const end of listeners) end()
}
