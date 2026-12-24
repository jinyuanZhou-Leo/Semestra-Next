import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs'
import { chmod, writeFile } from 'node:fs/promises'
import { extname, join, sep } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { DesktopFile } from '@semestra/desktop-bridge'
import { OPENS } from '../ipc.ts'
import { ORIGIN } from './forward.ts'

/** Another app may still have a copy open, or be about to read it; nobody comes back to it later. */
const KEPT_MS = 24 * 60 * 60 * 1000
const AT_ONCE = 4

/**
 * The copies of Semestra's files that other apps get (M19 §6): dragged out of the window, or
 * opened in the app the system has for them. Copies, because what they do with one is theirs: a
 * file dropped on the desktop may be moved there. Each time is a folder of its own.
 */
export class Copies {
  readonly #folder: string
  readonly #get: (url: string) => Promise<Response>
  /** The files and folders at the top of what was prepared, by its name. */
  readonly #prepared = new Map<string, string[]>()

  constructor(folder: string, get: (url: string) => Promise<Response>) {
    this.#folder = folder
    this.#get = get
    this.#clean()
  }

  /** Makes copies to drag; the name `toDrag` knows them by. */
  async prepare(files: readonly DesktopFile[]): Promise<string> {
    const name = randomUUID()
    const into = this.#new(name)
    const taken = new Map<string, Set<string>>()
    const waiting = [...files]
    const work = async () => {
      for (let file = waiting.shift(); file; file = waiting.shift())
        await this.#copy(file.url, join(into, ...(file.folders ?? []).map(safeName)), taken)
    }
    const done = await Promise.allSettled(Array.from({ length: AT_ONCE }, work))
    const failed = done.find((one) => one.status === 'rejected')
    if (failed) {
      rmSync(into, { recursive: true, force: true })
      throw failed.reason
    }
    this.#prepared.set(
      name,
      readdirSync(into).map((entry) => join(into, entry)),
    )
    return name
  }

  /** What to drag. Empty when some are gone: cleaned up, or moved to where they were dropped. */
  toDrag(name: string): string[] {
    const paths = this.#prepared.get(name) ?? []
    return paths.every((path) => existsSync(path)) ? paths : []
  }

  /** Whether the path is one of the copies. */
  has(path: string): boolean {
    return path.startsWith(this.#folder + sep)
  }

  /** Copies a file to open in another app; null for a kind that is not to be opened. */
  async toOpen(url: string): Promise<string | null> {
    const into = this.#new(randomUUID())
    const path = await this.#copy(url, into, new Map())
    if (!OPENS.includes(extname(path).slice(1).toLowerCase())) {
      rmSync(into, { recursive: true, force: true })
      return null
    }
    // Changes would not come back to Semestra: the app says so, instead of taking them.
    await chmod(path, 0o444)
    return path
  }

  #new(name: string): string {
    this.#clean()
    const folder = join(this.#folder, name)
    mkdirSync(folder, { recursive: true })
    return folder
  }

  async #copy(url: string, folder: string, taken: Map<string, Set<string>>): Promise<string> {
    const { href } = new URL(url, `${ORIGIN}/`)
    if (!href.startsWith(`${ORIGIN}/`)) throw new Error('not a file of Semestra')
    const response = await this.#get(href)
    if (!response.ok || !response.body) throw new Error(`${response.status} for a file`)
    const names = taken.get(folder) ?? new Set()
    taken.set(folder, names)
    const path = join(folder, unlike(safeName(nameOf(response)), names))
    mkdirSync(folder, { recursive: true })
    await pipeline(
      Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
      createWriteStream(path),
    )
    // As browsers mark what they download, so that Office opens it protected.
    if (process.platform === 'win32')
      await writeFile(`${path}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n').catch(
        () => undefined, // on a disk that keeps no such marks
      )
    return path
  }

  #clean(): void {
    mkdirSync(this.#folder, { recursive: true })
    for (const name of readdirSync(this.#folder)) {
      const folder = join(this.#folder, name)
      try {
        if (Date.now() - statSync(folder).mtimeMs < KEPT_MS) continue
        // Windows removes no file that is only to be read.
        if (process.platform === 'win32')
          for (const file of readdirSync(folder)) chmodSync(join(folder, file), 0o666)
        rmSync(folder, { recursive: true, force: true })
      } catch (error) {
        console.error('a copy stays', error) // open in another app, on Windows
      }
    }
  }
}

function nameOf(response: Response): string {
  const header = response.headers.get('content-disposition') ?? ''
  const name = /filename\*=UTF-8''([^;]+)/i.exec(header)?.[1]
  return name ? decodeURIComponent(name) : 'file'
}

/** Names Windows keeps for devices, whatever comes after a dot. */
const DEVICE = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i
// The longest name some disks take is 255 bytes, and Windows counts the whole path.
const LONGEST = 180

/** The name as every system takes it: the copy may go to a disk of another one. */
export function safeName(name: string): string {
  let safe = name
    .normalize('NFC')
    // oxlint-disable-next-line no-control-regex -- they are what is to go
    .replaceAll(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_')
    // They turn text around, so that a name can hide its extension.
    .replaceAll(/[\u202a-\u202e\u2066-\u2069]/g, '')
    .trim()
    .replace(/[. ]+$/, '')
    .replace(/^\./, '_')
  if (safe === '' || DEVICE.test(safe)) safe = `_${safe}`
  const extension = extname(safe).length <= 12 ? extname(safe) : ''
  let stem = [...safe.slice(0, safe.length - extension.length)]
  while (Buffer.byteLength(stem.join('') + extension) > LONGEST) stem = stem.slice(0, -1)
  return stem.join('').trimEnd() + extension
}

/** The name, or `name 2` where there is one like it already, also for disks that ignore case. */
function unlike(name: string, taken: Set<string>): string {
  const extension = extname(name)
  const stem = name.slice(0, name.length - extension.length)
  let free = name
  for (let n = 2; taken.has(free.toLowerCase()); n += 1) free = `${stem} ${n}${extension}`
  taken.add(free.toLowerCase())
  return free
}
