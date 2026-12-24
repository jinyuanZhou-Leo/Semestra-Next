import type { DesktopBridge } from '@semestra/desktop-bridge'

/**
 * What the desktop app gives its window (M19 §4), undefined in a browser. Only for what the
 * computer does (updates, notifications, starting at login, running the server): what an account can do here comes
 * from the server (`signs_in`, `reachable`), never from this.
 */
export function desktopApp(): DesktopBridge | undefined {
  return typeof window === 'undefined' ? undefined : window.semestraDesktop
}
