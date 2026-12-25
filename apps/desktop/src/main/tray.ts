import { join } from 'node:path'
import type { DesktopTray, DesktopTrayItem } from '@semestra/desktop-bridge'
import {
  app,
  Menu,
  nativeImage,
  Tray,
  type BrowserWindow,
  type MenuItemConstructorOptions,
  type WebContents,
} from 'electron'
import { Panel } from './panel.ts'
import type { Strings } from './strings.ts'

const mac = process.platform === 'darwin'
const linux = process.platform === 'linux'

/** A menu is as wide as its longest line. */
const LONGEST = 60

function line({ label, url }: DesktopTrayItem, openPage: (url: string) => void) {
  const short = label.length > LONGEST ? `${label.slice(0, LONGEST - 1)}…` : label
  return {
    // One `&` would underline the letter after it.
    label: short.replaceAll('&', '&&'),
    enabled: url !== undefined,
    click: () => {
      if (url !== undefined) openPage(url)
    },
  } satisfies MenuItemConstructorOptions
}

/**
 * The icon in macOS's menu bar and the tray of Windows and Linux (M19 §6). A click opens the page's
 * panel, the right button a menu to open and quit Semestra. Linux has only that menu, with the
 * page's lines in it: which click an app hears of depends on the desktop there (GNOME opens the
 * menu by itself and tells the app of a double click), and none says where the icon is.
 */
export class TrayIcon {
  /** What the page is to give it. */
  static readonly kind = linux ? 'menu' : 'panel'

  readonly #actions: { show(): void; openPage(url: string): void }
  #tray: Tray | null = null
  #strings: Strings | null = null
  #content: DesktopTray | null = null
  #panel: Panel | null = null
  #stopped = false

  constructor(actions: { show(): void; openPage(url: string): void }) {
    this.#actions = actions
  }

  set({ shown, strings }: { shown: boolean; strings: Strings }): void {
    this.#strings = strings
    if (this.#stopped) return
    if (shown) this.#tray ??= this.#create()
    else {
      this.#tray?.destroy()
      this.#tray = null
      this.#closePanel()
    }
    this.#showMenu()
  }

  /** What the page has for it; null: nothing, it opens the main window. */
  setContent(content: DesktopTray | null): void {
    if (content?.panel !== this.#content?.panel) this.#closePanel()
    this.#content = content
    this.#showMenu()
  }

  /** The panel's window, while there is one. */
  get panel(): BrowserWindow | null {
    return this.#panel?.window ?? null
  }

  has(contents: WebContents): boolean {
    return this.#panel?.has(contents) ?? false
  }

  hidePanel(): void {
    this.#panel?.hide()
  }

  fit(window: BrowserWindow, height: number): void {
    if (window === this.panel) this.#panel?.fit(height)
  }

  /** Semestra is quitting: the icon goes at once, the panel's page once it has saved. */
  stop(): void {
    this.#stopped = true
    this.hidePanel()
    this.#tray?.destroy()
    this.#tray = null
  }

  followTheme(): void {
    this.#panel?.followTheme()
  }

  #create(): Tray {
    // macOS draws a template in the menu bar's own color.
    const icon = join(import.meta.dirname, mac ? 'trayTemplate.png' : 'tray.png')
    const tray = new Tray(nativeImage.createFromPath(icon))
    // No tooltip in the Mac menu bar; a Windows tray icon is told apart by it.
    if (!mac) tray.setToolTip(app.name)
    if (linux) {
      tray.on('click', () => this.#actions.show())
      return tray
    }
    if (mac) tray.setIgnoreDoubleClickEvents(true)
    tray.on('click', () => {
      const panel = this.#ownPanel()
      if (panel) panel.toggle()
      else this.#actions.show()
    })
    // A click may follow.
    tray.on('mouse-enter', () => this.#ownPanel()?.prepare())
    tray.on('right-click', () => {
      this.hidePanel()
      tray.popUpContextMenu(this.#menu())
    })
    return tray
  }

  #ownPanel(): Panel | null {
    if (!this.#content || !this.#tray) return null
    const tray = this.#tray
    this.#panel ??= new Panel(this.#content.panel, () => tray.getBounds())
    return this.#panel
  }

  #closePanel(): void {
    void this.#panel?.close()
    this.#panel = null
  }

  /** Elsewhere the menu is made when it opens. */
  #showMenu(): void {
    if (linux) this.#tray?.setContextMenu(this.#menu())
  }

  #menu(): Menu {
    const separator = { type: 'separator' } as const
    const groups = linux ? (this.#content?.menu ?? []) : []
    return Menu.buildFromTemplate([
      ...groups
        .filter((group) => group.length > 0)
        .flatMap((group) => [
          ...group.map((item) => line(item, this.#actions.openPage)),
          separator,
        ]),
      { label: this.#strings?.open, click: this.#actions.show },
      ...(groups.length > 0 ? [] : [separator]),
      { role: 'quit', label: this.#strings?.quit },
    ])
  }
}
