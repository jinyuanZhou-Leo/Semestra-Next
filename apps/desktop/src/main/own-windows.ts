import { OWN_WINDOW, type DesktopWindow } from '@semestra/desktop-bridge'
import type { BrowserWindow, WebContents } from 'electron'
import { PAGE } from '../ipc.ts'
import { ORIGIN } from './forward.ts'
import { createOwnWindow, hide, isOwnPage, reloadAfterCrash, saved } from './windows.ts'

/** How far a window opens from the one before it. */
const STEP = 24

export function ownPage(url: string): URL | null {
  const to = URL.parse(url, `${ORIGIN}/`)
  return to && isOwnPage(to.href) && to.pathname.startsWith(OWN_WINDOW) ? to : null
}

/**
 * The windows of the pages that have one of their own, beside the main one (M19 §6): one for each
 * path. Such a window shows nothing else: any other page opens in the main one.
 */
export class OwnWindows {
  readonly #windows = new Map<string, BrowserWindow>()
  /** Closed by the user, their pages still saving. */
  readonly #closing = new Set<BrowserWindow>()
  readonly #loadInMain: (url: string) => void

  constructor(loadInMain: (url: string) => void) {
    this.#loadInMain = loadInMain
  }

  open(page: DesktopWindow): void {
    const to = ownPage(page.url)
    if (!to) return
    const open = this.#windows.get(to.pathname)
    if (open) {
      open.webContents.send(PAGE.navigate, to.href)
      this.#show(open)
      return
    }
    const window = createOwnWindow(page)
    if (!page.name) this.#stepAside(window)
    this.#windows.set(to.pathname, window)
    window.once('ready-to-show', () => window.show())
    window.on('close', (event) => {
      event.preventDefault()
      if (this.#closing.has(window)) return
      hide(window)
      this.#closing.add(window)
      // Unless it was opened again meanwhile. Its page is not asked: one that hangs never answers.
      void saved(window).then(() => {
        if (this.#closing.has(window)) window.destroy()
      })
    })
    window.on('closed', () => {
      this.#closing.delete(window)
      this.#windows.delete(to.pathname)
    })
    reloadAfterCrash(window, () => window.reload())
    // Leaving Semestra as it is (signed out, the account deleted): the main window goes there, and
    // what the others show is of an account that is gone.
    window.webContents.on('will-frame-navigate', (event) => {
      if (!event.isMainFrame || !isOwnPage(event.url) || ownPage(event.url)) return
      event.preventDefault()
      this.#loadInMain(event.url)
      this.destroy()
    })
    void window.loadURL(to.href).catch(() => undefined)
  }

  has(contents: WebContents): boolean {
    return this.all().some((window) => window.webContents === contents)
  }

  all(): BrowserWindow[] {
    return [...this.#windows.values()]
  }

  /**
   * While Semestra starts there is nothing to show in them; then they are as they were. Whether
   * the user had any of them on screen.
   */
  suspend(): boolean {
    const seen = this.all().some((window) => window.isVisible())
    for (const window of this.all()) hide(window)
    return seen
  }

  resume(): void {
    for (const window of this.all()) {
      if (this.#closing.has(window)) continue
      window.reload()
      window.showInactive()
    }
  }

  /** They go at once. */
  destroy(): void {
    for (const window of this.all()) window.destroy()
  }

  #show(window: BrowserWindow): void {
    this.#closing.delete(window)
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  }

  #stepAside(window: BrowserWindow): void {
    const others = this.all().filter((other) => other.isVisible()).length % 8
    const [x = 0, y = 0] = window.getPosition()
    if (others > 0) window.setPosition(x + others * STEP, y + others * STEP)
  }
}
