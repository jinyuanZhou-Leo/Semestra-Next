import { realpathSync } from 'node:fs'
import { sep } from 'node:path'

/**
 * The AppImage the app runs from; its own files are only a mount that goes with it. The variables
 * alone do not say so: what an AppImage starts (a terminal, a launcher) has those of that one.
 */
export function appImage(
  { APPIMAGE, APPDIR }: NodeJS.ProcessEnv = process.env,
  execPath = process.execPath,
): string | undefined {
  if (!APPIMAGE || !APPDIR) return undefined
  try {
    return realpathSync(execPath).startsWith(realpathSync(APPDIR) + sep) ? APPIMAGE : undefined
  } catch {
    return undefined
  }
}
