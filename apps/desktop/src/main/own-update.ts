import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync,
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Feed } from './feed.ts'
import { readJson, writeJson } from './files.ts'
import { remove, type Place } from './place.ts'
import { isNewer, type Offer } from './release.ts'

/**
 * New versions of the app itself (M19 §5): Electron and this code, as they are installed. One is
 * downloaded like the rest of a release and takes the app's place while that is not running,
 * which `src/replace` or, on Windows, the installer sees to.
 */

interface Staged {
  /** The release it is from, which it then calls itself. */
  version: string
  /** `Offer.shell`: the same in every release until the app itself changes. */
  shell: string
  sha256: string
}

interface State {
  /** Downloaded and checked. */
  staged: Staged | null
  /** Was to take over. Still here when the app starts: it says whether it did. */
  tried: Staged | null
  /** The `shell` that did not take over here: the user installs it, or the one after it comes. */
  refused: string | null
}

const NO_STATE: State = { staged: null, tried: null, refused: null }

export class OwnUpdate {
  readonly #folder: string
  readonly #statePath: string
  readonly #place: Place | null
  readonly #installed: string
  #state: State
  /** The newest `shell` a check has told of. */
  #newest: string | null = null

  /** `place` is null where the app cannot replace itself; `installed` is its version. */
  constructor(folder: string, place: Place | null, installed: string) {
    this.#folder = folder
    this.#statePath = join(folder, 'state.json')
    this.#place = place
    this.#installed = installed
    this.#state = { ...NO_STATE, ...(readJson(this.#statePath) as Partial<State> | null) }
    const { tried, staged } = this.#state
    if (tried) {
      const worked = !isNewer(tried.version, installed)
      if (!worked) console.error('the app did not become', tried.version)
      this.#note({ tried: null, refused: worked ? null : tried.shell })
    }
    // Another way was faster: the user installed it.
    if (staged && !isNewer(staged.version, installed)) this.#note({ staged: null })
  }

  /** The version that takes over when the app starts again. */
  get ready(): string | null {
    const { staged } = this.#state
    return staged && this.#place && existsSync(this.#path(this.#place)) ? staged.version : null
  }

  /** A newer app that the user has to install, as far as is known. */
  get byHand(): string | null {
    const newest = this.#newest
    if (!newest || !isNewer(newest, this.#installed)) return null
    return !this.#place || this.#state.refused === newest ? newest : null
  }

  #path(place: Place): string {
    return join(this.#folder, place.name)
  }

  /** The new version writes it once it is up. */
  get #up(): string {
    return join(this.#folder, 'up')
  }

  /** Whether the release has an app to download for here. */
  wants({ shell, own }: Offer): boolean {
    this.#newest = shell
    if (!this.#place || !own || !isNewer(shell, this.#installed)) return false
    if (shell === this.#state.refused) return false
    return !this.ready || isNewer(shell, this.#state.staged!.shell)
  }

  /** Gets it ready to take over; one that cannot be is left to the user (`byHand`). */
  async fetch(
    { version, shell, own }: Offer,
    feed: Feed,
    onProgress: (share: number) => void,
    signal: AbortSignal,
  ): Promise<void> {
    const place = this.#place!
    const { sha256 } = own!
    mkdirSync(this.#folder, { recursive: true })
    const file = join(this.#folder, `${sha256.slice(0, 12)}.download`)
    await feed.download(version, own!, file, onProgress, signal)
    this.#save({ staged: null })
    try {
      await place.prepare(file, this.#path(place))
    } catch (error) {
      // As good as one that did not take over: getting it again would not help.
      console.error('the new app', error)
      this.#note({ refused: shell })
      return
    }
    signal.throwIfAborted()
    this.#save({ staged: { version, shell, sha256 } })
  }

  /**
   * Starts what puts the new version in the app's place as soon as the app has quit, and opens it.
   * `log` hears how that goes. False when there is none, or it cannot: the app then goes on.
   */
  async replace(log: string): Promise<boolean> {
    const { staged } = this.#state
    const place = this.#place
    if (!staged || !place || !this.ready) return false
    try {
      const path = this.#path(place)
      if (place.isFile && (await sha256Of(path)) !== staged.sha256) throw new Error('changed')
      await place.verify?.(path)
      rmSync(this.#up, { force: true })
      // Noted first: whatever happens from here, it is not tried over and over.
      this.#save({ staged: null, tried: staged })
      const { command, args } = place.replacement(path, this.#up)
      const output = openSync(log, 'a')
      // From a folder that stays: the app's own is about to go.
      try {
        const helper = spawn(command, args, {
          cwd: homedir(),
          detached: true,
          stdio: ['ignore', output, output],
        })
        await new Promise((resolve, reject) => helper.once('spawn', resolve).once('error', reject))
        helper.unref()
      } finally {
        closeSync(output)
      }
      return true
    } catch (error) {
      console.error('the app cannot be replaced', error)
      this.#note({ staged: null, tried: null, refused: staged.shell })
      return false
    }
  }

  /** The app shows its window, or was closed in good order: this version works. */
  up(): void {
    if (!existsSync(this.#folder)) return
    try {
      writeFileSync(this.#up, this.#installed)
    } catch (error) {
      console.error('state', error)
    }
  }

  /** Deletes the version before, and downloads nothing goes on with. */
  async clean(): Promise<void> {
    const keep = new Set(['state.json', 'up'])
    if (this.ready) keep.add(this.#place!.name)
    for (const name of await readdir(this.#folder).catch(() => [])) {
      if (!keep.has(name)) await remove(join(this.#folder, name))
    }
  }

  #save(change: Partial<State>): void {
    this.#state = { ...this.#state, ...change }
    writeJson(this.#statePath, this.#state)
  }

  /** Where the app goes on without the note (a full disk, say). */
  #note(change: Partial<State>): void {
    try {
      this.#save(change)
    } catch (error) {
      console.error('state', error)
    }
  }
}

async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}
