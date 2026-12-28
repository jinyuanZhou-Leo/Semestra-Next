import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { format } from 'node:util'
import { app, dialog } from 'electron'
import { stringsFor } from './strings.ts'

let log: string | undefined
let oneBeforeWaits = () => false
let ending = false

/**
 * What goes wrong before the app is open ends it, with the reason in its log: without a window
 * nobody could quit it, and the version before could not come back (M19 §5). Where none comes
 * back, the user is told. `main.ts` imports this first, so that it holds for everything after.
 */
export function cannotStart(error: unknown): void {
  console.error('cannot start', error)
  if (ending) return
  ending = true
  if (oneBeforeWaits()) return app.exit(1)
  const end = () => {
    tell(error)
    app.exit(1)
  }
  // Before that, Linux shows no dialogs.
  if (process.platform === 'linux' && !app.isReady()) void app.whenReady().then(end)
  else end()
}
process.on('uncaughtException', cannotStart)

function tell(error: unknown): void {
  try {
    const { start_failed } = stringsFor(app.getPreferredSystemLanguages()[0] ?? '')
    const reason = error instanceof Error ? error.message : String(error)
    dialog.showErrorBox(start_failed, log ? `${reason}\n\n${log}` : reason)
  } catch (failed) {
    console.error('cannot tell', failed)
  }
}

/** The app is open. From here Electron tells the user about an error, and the app goes on. */
export function isOpen(): void {
  process.off('uncaughtException', cannotStart)
  process.on('uncaughtExceptionMonitor', (error) => console.error('uncaught', error))
}

/**
 * Errors go to this file, written before the next line runs: the app may be about to end.
 * `waits` is whether the version before comes back when this one ends.
 */
export function logTo(file: string, waits: () => boolean): void {
  oneBeforeWaits = waits
  mkdirSync(dirname(file), { recursive: true })
  log = file
  console.error = (...values: unknown[]) => {
    try {
      appendFileSync(file, `${new Date().toISOString()} ${format(...values)}\n`)
    } catch {
      // A full disk is no reason to stop.
    }
  }
}
