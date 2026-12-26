import { type DesktopBridge, OWN_WINDOW } from '@semestra/desktop-bridge'

/**
 * What the desktop app gives its window (M19 §4), undefined in a browser. Only for what the
 * computer does (updates, notifications, starting at login, running the server): what an account
 * can do here comes from the server (`signs_in`, `reachable`, `connectable`), never from this.
 */
export function desktopApp(): DesktopBridge | undefined {
  return typeof window === 'undefined' ? undefined : window.semestraDesktop
}

/** Whether `pathname` is a page the desktop app shows in a window of its own (M19 §6). */
export const hasOwnWindow = (pathname: string) => pathname.startsWith(OWN_WINDOW)
