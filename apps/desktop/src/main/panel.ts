import { screen, type BrowserWindow, type Rectangle, type WebContents } from 'electron'
import { ownPage } from './own-windows.ts'
import { panelPlace } from './panel-place.ts'
import { createPanelWindow, followThemeInPanel, saved } from './windows.ts'

const WIDTH = 320
/** How long opening waits for the page to say how high it is, and what it is until then. */
const WAIT_MS = 1000
const WAITING_HEIGHT = 360
/** A click on the icon takes the focus from the panel, which closes it before the click is heard. */
const SAME_CLICK_MS = 300

/**
 * A page beside the icon in the menu bar or tray, as macOS's own menu bar apps have it (M19 §6):
 * the icon opens and closes it, and so does a click anywhere else. Closed, it stays loaded.
 */
export class Panel {
  readonly #url: string
  readonly #iconPlace: () => Rectangle
  #window: BrowserWindow | null = null
  /** What the page said last. */
  #height: number | null = null
  /** Asked for, and waiting for the page. */
  #waiting: NodeJS.Timeout | undefined
  #closedAt = 0

  constructor(url: string, iconPlace: () => Rectangle) {
    this.#url = url
    this.#iconPlace = iconPlace
  }

  get window(): BrowserWindow | null {
    return this.#window
  }

  has(contents: WebContents): boolean {
    return this.#window?.webContents === contents
  }

  /** Loads the page, so that it is there when it is asked for. */
  prepare(): void {
    const to = ownPage(this.#url)
    if (this.#window || !to) return
    const window = createPanelWindow(WIDTH)
    this.#window = window
    window.on('blur', () => this.hide())
    window.on('close', (event) => {
      event.preventDefault()
      this.hide()
    })
    window.webContents.on('before-input-event', (event, { type, key }) => {
      if (type !== 'keyDown' || key !== 'Escape') return
      event.preventDefault()
      this.hide()
    })
    // Loaded anew the next time.
    window.webContents.on('render-process-gone', () => this.#drop())
    void window.loadURL(to.href).catch(() => undefined)
  }

  toggle(): void {
    if (this.#window?.isVisible()) return this.hide()
    if (Date.now() - this.#closedAt < SAME_CLICK_MS) return
    this.prepare()
    if (this.#height !== null) return this.#show()
    clearTimeout(this.#waiting)
    this.#waiting = setTimeout(() => this.#show(), WAIT_MS)
  }

  hide(): void {
    clearTimeout(this.#waiting)
    this.#waiting = undefined
    if (!this.#window?.isVisible()) return
    this.#closedAt = Date.now()
    this.#window.hide()
  }

  /** The page is this high now. */
  fit(height: number): void {
    if (!Number.isFinite(height) || height <= 0) return
    this.#height = height
    if (this.#waiting) this.#show()
    else if (this.#window?.isVisible()) this.#place()
  }

  followTheme(): void {
    if (this.#window) followThemeInPanel(this.#window)
  }

  /** It goes for good, once its page has saved. */
  async close(): Promise<void> {
    this.hide()
    if (this.#window) await saved(this.#window)
    this.#drop()
  }

  #drop(): void {
    this.hide()
    this.#height = null
    this.#window?.destroy()
    this.#window = null
  }

  #show(): void {
    clearTimeout(this.#waiting)
    this.#waiting = undefined
    if (!this.#window) return
    this.#place()
    this.#window.show()
    this.#window.focus()
  }

  #place(): void {
    const window = this.#window
    if (!window) return
    const icon = this.#iconPlace()
    // The page counts in its own pixels, which the user may have zoomed.
    const zoom = window.webContents.getZoomFactor()
    const { workArea } = screen.getDisplayMatching(icon)
    const wanted = {
      width: Math.round(WIDTH * zoom),
      height: Math.ceil((this.#height ?? WAITING_HEIGHT) * zoom),
    }
    window.setBounds(panelPlace(icon, workArea, wanted))
  }
}
