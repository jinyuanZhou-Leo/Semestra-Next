import { join } from 'node:path'
import { app, BrowserWindow, clipboard, Menu, session, shell, type WebContents } from 'electron'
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

export function createMainWindow(dark: boolean): BrowserWindow {
  return new BrowserWindow({
    name: 'main',
    windowStatePersistence: true,
    width: 1280,
    height: 840,
    minWidth: 360,
    minHeight: 480,
    show: false,
    title: 'Semestra',
    backgroundColor: dark ? '#0a0a0a' : '#ffffff',
    autoHideMenuBar: true,
    webPreferences: { ...locked, preload },
  })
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
export function guard(contents: WebContents, strings: Strings): void {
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
