import type { DesktopState } from '@semestra/desktop-bridge'
import { useSyncExternalStore } from 'react'
import { desktopApp } from '@/lib/desktop'

/** The desktop app's state (M19 §4): read once, then kept current by the app itself. */

let state: DesktopState | undefined
let loading: Promise<void> | undefined
const listeners = new Set<() => void>()

function set(next: DesktopState) {
  state = next
  for (const listener of listeners) listener()
}

export function loadDesktopState(): Promise<void> {
  const app = desktopApp()
  if (!app) return Promise.resolve()
  loading ??= (async () => {
    app.onState(set)
    set(await app.state())
  })()
  return loading
}

export const desktopState = () => loadDesktopState().then(() => state)

function subscribe(listener: () => void) {
  listeners.add(listener)
  void loadDesktopState()
  return () => listeners.delete(listener)
}

/** Undefined until the app has answered, and in a browser. */
export function useDesktopState(): DesktopState | undefined {
  return useSyncExternalStore(subscribe, () => state)
}

/** For tests: each has an app of its own. */
export function forgetDesktopState(): void {
  state = undefined
  loading = undefined
}
