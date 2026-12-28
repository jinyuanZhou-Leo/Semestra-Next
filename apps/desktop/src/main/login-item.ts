import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { appImage } from './app-image.ts'

/** Starting with the computer, without a window. */

const HIDDEN = '--hidden'
const windows = { args: [HIDDEN] }

/** Linux has no call for it: a desktop entry in the user's autostart folder. */
function autostartEntry(): string {
  const config = process.env.XDG_CONFIG_HOME || join(app.getPath('home'), '.config')
  return join(config, 'autostart', `${app.name}.desktop`)
}

export function opensAtLogin(): boolean {
  if (process.platform === 'linux') return existsSync(autostartEntry())
  const options = process.platform === 'win32' ? windows : undefined
  return app.getLoginItemSettings(options).openAtLogin
}

export function setOpensAtLogin(on: boolean): void {
  if (process.platform !== 'linux') {
    const options = process.platform === 'win32' ? windows : {}
    app.setLoginItemSettings({ openAtLogin: on, ...options })
    return
  }
  const entry = autostartEntry()
  if (!on) return rmSync(entry, { force: true })
  mkdirSync(join(entry, '..'), { recursive: true })
  // An AppImage runs from a temporary mount; this is the file itself.
  const program = appImage() ?? process.execPath
  writeFileSync(
    entry,
    `[Desktop Entry]\nType=Application\nName=${app.name}\nExec="${program}" ${HIDDEN}\n`,
  )
}

/** What the app was started with that it keeps when it starts itself again: not the files. */
export function lastingArgs(): string[] {
  return process.argv.slice(1).filter((arg) => arg.startsWith('--') && arg !== HIDDEN)
}

/** Whether the system started the app at login, rather than the user now. */
export function startedAtLogin(): boolean {
  if (process.platform === 'darwin') return app.getLoginItemSettings().wasOpenedAtLogin
  return process.argv.includes(HIDDEN)
}
