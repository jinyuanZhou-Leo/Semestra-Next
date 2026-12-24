import { app, Menu, Tray, nativeImage, type MenuItemConstructorOptions } from 'electron'
import { join } from 'node:path'
import type { Strings } from './strings.ts'

export function setMenu(s: Strings, openSettings: () => void, development: boolean): void {
  const mac = process.platform === 'darwin'
  const settings: MenuItemConstructorOptions = {
    label: s.settings,
    accelerator: 'CmdOrCtrl+,',
    click: openSettings,
  }
  const separator: MenuItemConstructorOptions = { type: 'separator' }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'Semestra',
        submenu: mac
          ? [
              { role: 'about', label: s.about },
              separator,
              settings,
              separator,
              { role: 'services', label: s.services },
              separator,
              { role: 'hide', label: s.hide },
              { role: 'hideOthers', label: s.hideOthers },
              { role: 'unhide', label: s.showAll },
              separator,
              { role: 'quit', label: s.quit },
            ]
          : [settings, separator, { role: 'quit', label: s.quit }],
      },
      {
        label: s.edit,
        submenu: [
          { role: 'undo', label: s.undo },
          { role: 'redo', label: s.redo },
          separator,
          { role: 'cut', label: s.cut },
          { role: 'copy', label: s.copy },
          { role: 'paste', label: s.paste },
          { role: 'pasteAndMatchStyle', label: s.pasteAndMatch },
          { role: 'selectAll', label: s.selectAll },
        ],
      },
      {
        label: s.view,
        submenu: [
          { role: 'reload', label: s.reload },
          ...(development ? [{ role: 'toggleDevTools' } as const] : []),
          separator,
          { role: 'resetZoom', label: s.actualSize },
          { role: 'zoomIn', label: s.zoomIn },
          { role: 'zoomOut', label: s.zoomOut },
          separator,
          { role: 'togglefullscreen', label: s.fullScreen },
        ],
      },
      {
        role: 'window',
        label: s.window,
        submenu: [
          { role: 'minimize', label: s.minimize },
          { role: 'close', label: s.close },
        ],
      },
    ]),
  )
}

/** Windows and Linux: how to get back to Semestra while its window is closed (macOS: the Dock). */
export function createTray(s: Strings, open: () => void): Tray | null {
  if (process.platform === 'darwin') return null
  const icon = nativeImage.createFromPath(join(import.meta.dirname, 'tray.png'))
  const tray = new Tray(icon)
  tray.setToolTip(app.name)
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: s.open, click: open },
      { type: 'separator' },
      { role: 'quit', label: s.quit },
    ]),
  )
  tray.on('click', open)
  return tray
}
