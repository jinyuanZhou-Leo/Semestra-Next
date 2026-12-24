import { once } from 'node:events'
import { join } from 'node:path'
import type { DesktopWindow } from '@semestra/desktop-bridge'
import {
  app,
  BrowserWindow,
  clipboard,
  Menu,
  nativeTheme,
  session,
  shell,
  type WebContents,
} from 'electron'
import { PAGE } from '../ipc.ts'
import { ORIGIN } from './forward.ts'
import type { Strings } from './strings.ts'

/** The app's windows and what may be opened in them (M19 §6). */

const preload = join(import.meta.dirname, 'preload.cjs')

const locked = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  // Chromium's PDF viewer, for files opened in a window of their own and Canvas previews.
  plugins: true,
}

/**
 * No title bar (M19 §6): the page goes up to the top edge and leaves room for the system's window
 * buttons, whose place it knows from CSS (`env(titlebar-area-*)`). As high as the page's top row.
 */
const BAR = 48

const background = () => (nativeTheme.shouldUseDarkColors ? '#0a0a0a' : '#ffffff')

const look = () => ({
  backgroundColor: background(),
  titleBarOverlay: {
    color: '#00000000',
    symbolColor: nativeTheme.shouldUseDarkColors ? '#fafafa' : '#0a0a0a',
    height: BAR,
  },
})

/** Follows a change of the theme with what the system draws in the window. */
export function followTheme(window: BrowserWindow): void {
  const { backgroundColor, titleBarOverlay } = look()
  window.setBackgroundColor(backgroundColor)
  if (process.platform !== 'darwin') window.setTitleBarOverlay(titleBarOverlay)
}

const shared = () =>
  ({
    ...look(),
    title: 'Semestra',
    show: false,
    titleBarStyle: 'hidden',
    // The middle of the buttons in the middle of the row.
    trafficLightPosition: { x: 18, y: 17 },
    webPreferences: { ...locked, preload },
  }) satisfies Electron.BrowserWindowConstructorOptions

export function createMainWindow(): BrowserWindow {
  return new BrowserWindow({
    ...shared(),
    name: 'main',
    windowStatePersistence: true,
    width: 1280,
    height: 840,
    minWidth: 800,
    minHeight: 560,
  })
}

/** For a page of its own (`own-windows.ts`). */
export function createOwnWindow({ width, height, name }: DesktopWindow): BrowserWindow {
  return new BrowserWindow({
    ...shared(),
    ...(name && { name, windowStatePersistence: true }),
    width,
    height,
    minWidth: 640,
    minHeight: 480,
  })
}

/** For the page at the icon in the menu bar or tray (`panel.ts`): a frame around it, no more. */
export function createPanelWindow(width: number): BrowserWindow {
  const window = new BrowserWindow({
    // On macOS it takes the keyboard without bringing the app's other windows forward.
    ...(process.platform === 'darwin' && { type: 'panel' }),
    title: 'Semestra',
    show: false,
    frame: false,
    width,
    height: width,
    backgroundColor: background(),
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    // Closed, its page goes on as if seen: it says its height and is current when it opens.
    webPreferences: { ...locked, preload, backgroundThrottling: false },
  })
  window.excludedFromShownWindowsMenu = true
  return window
}

/** Follows a change of the theme with what shows of a panel before its page does. */
export function followThemeInPanel(window: BrowserWindow): void {
  window.setBackgroundColor(background())
}

export function createAboutWindow(title: string): BrowserWindow {
  return new BrowserWindow({
    ...shared(),
    title,
    width: 320,
    height: 380,
    useContentSize: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
  })
}

/** On macOS a window that is hidden while in full screen would leave its empty screen behind. */
export function hide(window: BrowserWindow): void {
  if (process.platform !== 'darwin' || !window.isFullScreen()) return window.hide()
  window.once('leave-full-screen', () => window.hide())
  window.setFullScreen(false)
}

/** How long a page that is to go may take to save. */
const SAVING_MS = 5000

/** Has the window's page save what was changed last, before it goes. */
export async function saved({ webContents: page }: BrowserWindow): Promise<void> {
  if (!isOwnPage(page.getURL()) || page.isCrashed()) return
  const answer = once(page.ipc, PAGE.saved, { signal: AbortSignal.timeout(SAVING_MS) })
  page.send(PAGE.save)
  await answer.catch(() => undefined)
}

/** A page that crashes again within this time is loaded again only after it. */
const CRASHED_AGAIN_MS = 10_000

/** Without its process a window stays empty: `load` fills it, unless something else does first. */
export function reloadAfterCrash({ webContents: page }: BrowserWindow, load: () => void): void {
  let crashedAt = 0
  let timer: NodeJS.Timeout | undefined
  const stop = () => clearTimeout(timer)
  page.on('render-process-gone', () => {
    const again = Date.now() - crashedAt < CRASHED_AGAIN_MS
    crashedAt = Date.now()
    stop()
    timer = setTimeout(load, again ? CRASHED_AGAIN_MS : 0)
  })
  page.on('did-start-loading', stop)
  page.on('destroyed', stop)
}

function originOf(url: string): string | null {
  // `URL.origin` is "null" for schemes the URL standard does not know, like ours.
  const parsed = URL.parse(url)
  return parsed && `${parsed.protocol}//${parsed.host}`
}

export function isOwnPage(url: string): boolean {
  return originOf(url) === ORIGIN
}

const OUTSIDE = new Set(['https:', 'http:', 'mailto:'])

function openOutside(url: string): void {
  if (OUTSIDE.has(URL.parse(url)?.protocol ?? '')) void shell.openExternal(url)
}

/**
 * Only Semestra's own pages open in the app's windows; everything else goes to the browser (or
 * nowhere). So nothing foreign ever runs beside the page that can reach the data.
 */
export function guard(contents: WebContents, texts: () => Strings): void {
  contents.setWindowOpenHandler(({ url }) => {
    if (!isOwnPage(url)) {
      openOutside(url)
      return { action: 'deny' }
    }
    // A file in a window of its own. It has no preload, so none of the app's calls.
    return {
      action: 'allow',
      overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: locked },
    }
  })
  contents.on('will-frame-navigate', (event) => {
    if (isOwnPage(event.url) || (!event.isMainFrame && event.url.startsWith('blob:'))) return
    event.preventDefault()
    if (event.isMainFrame) openOutside(event.url)
  })
  contents.on('will-attach-webview', (event) => event.preventDefault())
  contents.on('context-menu', (_event, at) => {
    const { editFlags: can } = at
    const strings = texts()
    const items: Electron.MenuItemConstructorOptions[] = []
    if (at.linkURL && !isOwnPage(at.linkURL)) {
      items.push({
        label: strings.copyLink,
        click: () => clipboard.writeText(at.linkURL),
      })
    }
    if (at.mediaType === 'image') {
      items.push({ label: strings.copyImage, click: () => contents.copyImageAt(at.x, at.y) })
    }
    if (at.isEditable) {
      items.push(
        { role: 'cut', label: strings.cut, enabled: can.canCut },
        { role: 'copy', label: strings.copy, enabled: can.canCopy },
        { role: 'paste', label: strings.paste, enabled: can.canPaste },
        { role: 'selectAll', label: strings.selectAll, enabled: can.canSelectAll },
      )
    } else if (at.selectionText.trim()) {
      items.push({ role: 'copy', label: strings.copy })
    }
    if (items.length > 0) Menu.buildFromTemplate(items).popup()
  })
}

const ALLOWED = new Set(['clipboard-sanitized-write', 'fullscreen'])

export function lockSession(): void {
  const own = session.defaultSession
  own.setPermissionRequestHandler((_contents, permission, answer) =>
    answer(ALLOWED.has(permission)),
  )
  own.setPermissionCheckHandler((_contents, permission) => ALLOWED.has(permission))
  own.setDevicePermissionHandler(() => false)
  // Elsewhere Chromium downloads dictionaries from Google, even with the checker off; macOS has
  // its own.
  if (process.platform !== 'darwin') {
    own.setSpellCheckerEnabled(false)
    own.setSpellCheckerDictionaryDownloadURL('app://none/')
  }
  // A file opened in a window of its own that turns out to be a download leaves it empty.
  own.on('will-download', (_event, _item, contents) => {
    if (contents && !contents.getURL()) BrowserWindow.fromWebContents(contents)?.close()
  })
  app.on('certificate-error', (event, _contents, _url, _error, _certificate, answer) => {
    event.preventDefault()
    answer(false)
  })
}
