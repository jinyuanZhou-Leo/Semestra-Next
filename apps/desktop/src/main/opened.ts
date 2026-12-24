import { readFile, stat } from 'node:fs/promises'
import { statSync } from 'node:fs'
import { basename, extname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { DesktopOpenedFile } from '@semestra/desktop-bridge'

/** What Semestra is offered for in "Open with" (`electron-builder.yml`, `assets/installer.nsh`). */
const KINDS = new Set(['.pdf', '.ics'])

/** Far above what the page takes: only so that the app does not read a film. */
const LARGEST = 200 * 1024 * 1024

/** The files among what the app was started with. */
export function filesIn(args: readonly string[], folder: string): string[] {
  return args.flatMap((arg) => {
    try {
      // Some file managers on Linux give addresses instead of paths, never of another computer.
      const path = resolve(folder, arg.startsWith('file:///') ? fileURLToPath(arg) : arg)
      const wanted = KINDS.has(extname(path).toLowerCase())
      return wanted && statSync(path, { throwIfNoEntry: false })?.isFile() ? [path] : []
    } catch {
      return [] // not an address after all
    }
  })
}

/** macOS names files chosen together one after the other. */
const TOGETHER_MS = 300

/**
 * The files the user opened with Semestra (M19 §6), until the page takes them: it may not be there
 * yet, or have something else open. Only the page knows what they are for.
 */
export class Opened {
  #coming: string[] = []
  #waiting: string[] = []
  #timer: NodeJS.Timeout | undefined
  readonly #heard: () => void

  constructor(heard: () => void) {
    this.#heard = heard
  }

  add(paths: readonly string[]): void {
    if (paths.length === 0) return
    this.#coming.push(...paths)
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => {
      this.#waiting.push(...this.#coming.splice(0))
      this.#heard()
    }, TOGETHER_MS)
  }

  get any(): boolean {
    return this.#waiting.length > 0
  }

  take(): Promise<DesktopOpenedFile[]> {
    return Promise.all(this.#waiting.splice(0).map(read))
  }
}

async function read(path: string): Promise<DesktopOpenedFile> {
  const name = basename(path)
  try {
    if ((await stat(path)).size > LARGEST) return { name, data: null }
    return { name, data: await readFile(path) }
  } catch (error) {
    console.error('cannot read an opened file', error)
    return { name, data: null }
  }
}
