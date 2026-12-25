import { OWN_WINDOW, SPARE_WINDOW, type DesktopWindow } from '@semestra/desktop-bridge'
import { BrowserWindow, screen, type WebContents } from 'electron'
import { PAGE } from '../ipc.ts'
import { ORIGIN } from './forward.ts'
import type { WindowPlace } from './settings.ts'
import { windowPlace } from './window-place.ts'
import { createOwnWindow, hide, isOwnPage, reloadAfterCrash, saved } from './windows.ts'

/** How far a window opens from the one before it. */
const STEP = 24

/** How long the pages just opened have the computer to themselves before the spare one loads. */
const SPARE_AFTER_MS = 2000

/** Where the user left the windows with a name. */
interface Places {
  get(name: string): WindowPlace | undefined
  set(name: string, place: WindowPlace): void
}

export function ownPage(url: string): URL | null {
  const to = URL.parse(url, `${ORIGIN}/`)
  return to && isOwnPage(to.href) && to.pathname.startsWith(OWN_WINDOW) ? to : null
}

/**
 * The windows of the pages that have one of their own, beside the main one (M19 §6): one for each
 * path. Such a window shows nothing else: any other page opens in the main one.
 *
 * Loading Semestra is most of what opening a window takes, so while the main window is in use one
 * more is kept ready, hidden and without a page: the next page to open takes it.
 */
export class OwnWindows {
  readonly #windows = new Map<string, BrowserWindow>()
  /** Closed by the user, their pages still saving. */
  readonly #closing = new Set<BrowserWindow>()
  /** `ready` once its page can be sent elsewhere. */
  #spare: { window: BrowserWindow; ready: boolean } | null = null
  /** Whether there is to be a spare one. */
  #keepsSpare = false
  #making: NodeJS.Timeout | undefined
  readonly #loadInMain: (url: string) => void
  readonly #places: Places

  constructor(loadInMain: (url: string) => void, places: Places) {
    this.#loadInMain = loadInMain
    this.#places = places
  }

  /** Whether a window is kept ready for the next page. */
  keepSpare(keep: boolean): void {
    if (keep === this.#keepsSpare) return
    this.#keepsSpare = keep
    if (keep) return this.#makeSpare()
    clearTimeout(this.#making)
    this.#spare?.window.destroy()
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
    const spare = this.#spare
    this.#spare = null
    if (!spare?.ready) spare?.window.destroy()
    const window = spare?.ready ? spare.window : this.#create()
    this.#windows.set(to.pathname, window)
    this.#place(window, page)
    if (spare?.ready) {
      window.webContents.send(PAGE.navigate, to.href)
      this.#show(window)
    } else {
      window.once('ready-to-show', () => window.show())
      void window.loadURL(to.href).catch(() => undefined)
    }
    this.#makeSpare()
  }

  #makeSpare(): void {
    clearTimeout(this.#making)
    if (!this.#keepsSpare) return
    this.#making = setTimeout(() => {
      if (this.#spare) return
      const spare = { window: this.#create(), ready: false }
      this.#spare = spare
      const { webContents: page } = spare.window
      page.ipc.on(PAGE.listening, () => (spare.ready = true))
      // Its page is loaded again (`reloadAfterCrash`); until then it hears nothing.
      page.on('render-process-gone', () => (spare.ready = false))
      void spare.window.loadURL(ORIGIN + SPARE_WINDOW).catch(() => undefined)
    }, SPARE_AFTER_MS)
  }

  #create(): BrowserWindow {
    const window = createOwnWindow()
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
      if (this.#spare?.window === window) this.#spare = null
      for (const [path, one] of this.#windows) if (one === window) this.#windows.delete(path)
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
    return window
  }

  has(contents: WebContents): boolean {
    return this.all().some((window) => window.webContents === contents)
  }

  all(): BrowserWindow[] {
    return [...this.#windows.values(), ...(this.#spare ? [this.#spare.window] : [])]
  }

  /**
   * While Semestra starts there is nothing to show in them; then they are as they were. Whether
   * the user had any of them on screen.
   */
  suspend(): boolean {
    this.keepSpare(false)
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
    this.keepSpare(false)
    for (const window of this.all()) window.destroy()
  }

  #show(window: BrowserWindow): void {
    this.#closing.delete(window)
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  }

  /** Where it opens; one with a name says from now on where the user leaves it. */
  #place(window: BrowserWindow, { name, width, height }: DesktopWindow): void {
    const left = name ? this.#places.get(name) : undefined
    const front = BrowserWindow.getFocusedWindow()
    const here = front ? screen.getDisplayMatching(front.getBounds()) : screen.getPrimaryDisplay()
    const areas = screen.getAllDisplays().map(({ workArea }) => workArea)
    window.setBounds(windowPlace({ width, height }, left?.bounds, here.workArea, areas))
    if (!name) return this.#stepAside(window)
    if (left?.maximized) window.maximize()
    const keep = () => {
      if (window.isVisible())
        this.#places.set(name, {
          bounds: window.getNormalBounds(),
          maximized: window.isMaximized(),
        })
    }
    // Before the window hides (`#create`), and when the app takes it away.
    window.prependListener('close', keep)
  }

  #stepAside(window: BrowserWindow): void {
    const others = this.all().filter((other) => other.isVisible()).length % 8
    const [x = 0, y = 0] = window.getPosition()
    if (others > 0) window.setPosition(x + others * STEP, y + others * STEP)
  }
}
