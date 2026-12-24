import type { DesktopMenu, DesktopMenuItem } from '@semestra/desktop-bridge'
import { app, Menu, nativeImage, Tray, type MenuItemConstructorOptions } from 'electron'
import { join } from 'node:path'
import type { Strings } from './strings.ts'

/**
 * The menus (M19 §6): what every app has, in the places the system gives it, and the page's own
 * commands among them. macOS shows them in its menu bar; elsewhere the window has no bar and a
 * button in the page opens them as one menu (`showMenu`). Their shortcuts work everywhere.
 */

const mac = process.platform === 'darwin'
const separator: MenuItemConstructorOptions = { type: 'separator' }

export interface MenuActions {
  about(): void
  checkForUpdate(): void
  settings(): void
  openLogs(): void
  /** One of the page's commands. */
  command(item: DesktopMenuItem): void
}

export function setMenu(
  s: Strings,
  /** null while the page is not there. */
  page: DesktopMenu | null,
  actions: MenuActions,
  { fullScreen, development }: { fullScreen: boolean; development: boolean },
): void {
  const item = (from: DesktopMenuItem): MenuItemConstructorOptions => ({
    label: from.label,
    enabled: from.enabled ?? true,
    ...(from.items
      ? { submenu: from.items.map(item) }
      : {
          accelerator: from.shortcut,
          registerAccelerator: !from.shortcutShownOnly,
          // macOS registers every shortcut.
          click: (_item, _window, event) => {
            if (from.shortcutShownOnly && event.triggeredByAccelerator) return
            actions.command(from)
          },
        }),
  })
  /** The page's groups, then the app's own, with a line between any two. */
  const menu = (
    label: string,
    groups: DesktopMenuItem[][] | undefined,
    ...own: MenuItemConstructorOptions[][]
  ): MenuItemConstructorOptions => ({
    label,
    submenu: [...(groups ?? []).map((group) => group.map(item)), ...own]
      .filter((group) => group.length > 0)
      .flatMap((group, index) => (index > 0 ? [separator, ...group] : group)),
  })
  const quit: MenuItemConstructorOptions = { role: 'quit', label: s.quit }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      menu(
        'Semestra',
        undefined,
        [
          { label: s.about, click: actions.about },
          { label: s.checkForUpdates, click: actions.checkForUpdate },
        ],
        [
          {
            label: s.settings,
            accelerator: 'CmdOrCtrl+,',
            enabled: !!page,
            click: actions.settings,
          },
        ],
        mac ? [{ role: 'services', label: s.services }] : [],
        mac
          ? [
              { role: 'hide', label: s.hide },
              { role: 'hideOthers', label: s.hideOthers },
              { role: 'unhide', label: s.showAll },
            ]
          : [],
        [quit],
      ),
      menu(s.file, page?.file, [{ role: 'close', label: s.closeWindow }]),
      menu(
        s.edit,
        undefined,
        [
          { role: 'undo', label: s.undo },
          { role: 'redo', label: s.redo },
        ],
        [
          { role: 'cut', label: s.cut },
          { role: 'copy', label: s.copy },
          { role: 'paste', label: s.paste },
          { role: 'pasteAndMatchStyle', label: s.pasteAndMatch },
          { role: 'selectAll', label: s.selectAll },
        ],
      ),
      menu(
        s.view,
        page?.view,
        [
          { role: 'resetZoom', label: s.actualSize },
          { role: 'zoomIn', label: s.zoomIn },
          { role: 'zoomOut', label: s.zoomOut },
        ],
        [{ role: 'togglefullscreen', label: fullScreen ? s.exitFullScreen : s.enterFullScreen }],
        development ? [{ role: 'reload' }, { role: 'toggleDevTools' }] : [],
      ),
      ...(page ? [menu(s.go, page.go)] : []),
      // macOS lists the open windows at its end.
      {
        ...menu(s.window, undefined, [
          { role: 'minimize', label: s.minimize },
          { role: 'zoom', label: s.zoom, visible: mac },
        ]),
        role: 'window',
      },
      {
        ...menu(s.help, page?.help, [{ label: s.openLogs, click: actions.openLogs }]),
        role: 'help',
      },
    ]),
  )
}

/** Windows and Linux: how to get back to Semestra while its window is closed (macOS: the Dock). */
export function createTray(open: () => void): Tray | null {
  if (mac) return null
  const icon = nativeImage.createFromPath(join(import.meta.dirname, 'tray.png'))
  const tray = new Tray(icon)
  tray.setToolTip(app.name)
  tray.on('click', open)
  return tray
}

export function setTrayMenu(tray: Tray, s: Strings, open: () => void): void {
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: s.open, click: open },
      separator,
      { role: 'quit', label: s.quit },
    ]),
  )
}
