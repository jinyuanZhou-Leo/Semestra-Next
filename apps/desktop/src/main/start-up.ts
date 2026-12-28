import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { format } from 'node:util'
import { app } from 'electron'

/**
 * What goes wrong before the app is open ends it, with the reason in its log: without a window
 * nobody could quit it, and the version before could not come back (M19 §5). `main.ts` imports
 * this first, so that it holds for everything after.
 */
export function cannotStart(error: unknown): void {
  console.error('cannot start', error)
  app.exit(1)
}
process.on('uncaughtException', cannotStart)

/** The app is open. From here Electron tells the user about an error, and the app goes on. */
export function isOpen(): void {
  process.off('uncaughtException', cannotStart)
  process.on('uncaughtExceptionMonitor', (error) => console.error('uncaught', error))
}

/** Errors go to this file, written before the next line runs: the app may be about to end. */
export function logTo(file: string): void {
  mkdirSync(dirname(file), { recursive: true })
  console.error = (...values: unknown[]) => {
    try {
      appendFileSync(file, `${new Date().toISOString()} ${format(...values)}\n`)
    } catch {
      // A full disk is no reason to stop.
    }
  }
}
