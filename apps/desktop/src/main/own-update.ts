import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync,
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Feed } from './feed.ts'
import { readJson, writeJson } from './files.ts'
import { remove, Unusable, type Place } from './place.ts'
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

interface Tried extends Staged {
  /** What puts it in the app's place, and since when. */
  helper: number | null
  at: number
}

interface State {
  /** Downloaded and checked. */
  staged: Staged | null
  /** Was to take over. Still here when the app starts: it says whether it did. */
  tried: Tried | null
  /** The `shell` that does not work here: the user installs it, or the one after it comes. */
  refused: string | null
  /** How often something else got in the way of a `shell`. */
  trouble: { shell: string; times: number } | null
}

const NO_STATE: State = { staged: null, tried: null, refused: null, trouble: null }
/** What gets in the way every time is not going to pass. */
const MAX_TROUBLE = 3
/** Longer than putting the new version there takes. */
const REPLACING_MS = 5 * 60 * 1000

const readState = (folder: string): State => ({
  ...NO_STATE,
  ...(readJson(join(folder, 'state.json')) as Partial<State> | null),
})

/** The version being put in the app's place right now, by a helper that still runs. */
function onItsWay(folder: string): string | null {
  const { tried } = readState(folder)
  if (!tried?.helper) return null
  if (existsSync(join(folder, OUTCOME))) return null // the one before is back
  const since = Date.now() - tried.at
  if (since < 0 || since > REPLACING_MS) return null
  try {
    process.kill(tried.helper, 0)
    return tried.version
  } catch {
    return null
  }
}

/**
 * Whether the new version is just being put in the place of this one, which the user opened
 * meanwhile. It is to go at once: the new one opens in a moment, and could not beside it.
 */
export function beingReplaced(folder: string, installed: string): boolean {
  const version = onItsWay(folder)
  return version !== null && isNewer(version, installed)
}

/**
 * Whether this version was just put here and the one before comes back should it end. On Windows
 * the installer has removed that one.
 */
export function oneBeforeWaits(
  folder: string,
  installed: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform !== 'win32' && onItsWay(folder) === installed
}

/** The files of `Exchange`. */
const UP = 'up'
const OUTCOME = 'outcome'

export class OwnUpdate {
  readonly #folder: string
  readonly #statePath: string
  readonly #place: Place | null
  readonly #installed: string
  #state: State
  /** The newest `shell` a check has told of. */
  #newest: string | null = null
  /** The new version of the last check is not here yet. */
  #unfinished = false
  /** This version is new here, and the one before is still needed should it end. */
  #onTrial = false

  /** `place` is null where the app cannot replace itself; `installed` is its version. */
  constructor(folder: string, place: Place | null, installed: string) {
    this.#folder = folder
    this.#statePath = join(folder, 'state.json')
    this.#place = place
    this.#installed = installed
    this.#state = readState(folder)
    const { tried, staged } = this.#state
    if (tried) this.#conclude(tried)
    // Another way was faster: the user installed it.
    if (staged && !isNewer(staged.version, installed)) this.#note({ staged: null })
  }

  /** Whether the last new version took over. */
  #conclude({ version, shell, sha256 }: Tried): void {
    if (!isNewer(version, this.#installed)) {
      this.#onTrial = true // until it is `up`: it may yet end, and the one before has to know
      return
    }
    console.error('the app did not become', version)
    if (readText(join(this.#folder, OUTCOME)) === 'failed') {
      return this.#note({ tried: null, refused: shell })
    }
    // It never ran: the computer went off, say. What was downloaded is still there.
    this.#note({ tried: null, staged: { version, shell, sha256 } })
    this.#inTheWay(shell)
  }

  /** Something that may pass got in the way of this one; not for ever. */
  #inTheWay(shell: string): void {
    const { trouble } = this.#state
    const times = (trouble?.shell === shell ? trouble.times : 0) + 1
    if (times < MAX_TROUBLE) this.#note({ trouble: { shell, times } })
    else this.#note({ trouble: null, staged: null, refused: shell })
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

  /** Whether the last check found a new one that did not get here: the next goes on with it. */
  get unfinished(): boolean {
    return this.#unfinished
  }

  /** Whether the release has an app to download for here. */
  wants({ shell, own }: Offer): boolean {
    this.#newest = shell
    const open = this.#place && own && isNewer(shell, this.#installed)
    this.#unfinished = Boolean(
      open &&
      shell !== this.#state.refused &&
      (!this.ready || isNewer(shell, this.#state.staged!.shell)),
    )
    return this.#unfinished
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
    const name = `${sha256.slice(0, 12)}${PARTIAL}`
    for (const other of await readdir(this.#folder)) {
      if (other.endsWith(PARTIAL) && other !== name) await remove(join(this.#folder, other))
    }
    const file = join(this.#folder, name)
    await feed.download(version, own!, file, onProgress, signal)
    this.#save({ staged: null })
    try {
      await place.prepare(file, this.#path(place))
    } catch (error) {
      if (!(error instanceof Unusable)) {
        this.#inTheWay(shell)
        throw error
      }
      // As good as one that did not come up: getting it again would not help.
      console.error('the new app', error)
      this.#unfinished = false
      this.#note({ refused: shell })
      return
    }
    signal.throwIfAborted()
    this.#save({ staged: { version, shell, sha256 } })
    this.#unfinished = false
  }

  /**
   * Starts what puts the new version in the app's place as soon as the app has quit, and opens it.
   * `log` hears how that goes. False when there is none, it cannot, or `still` says that it is no
   * longer the moment: the app then goes on.
   */
  async replace(log: string, still = () => true): Promise<boolean> {
    const { staged } = this.#state
    const place = this.#place
    if (!staged || !place || !this.ready) return false
    try {
      const path = this.#path(place)
      if (place.isFile && (await sha256Of(path)) !== staged.sha256) {
        throw new Unusable('changed')
      }
      await place.verify?.(path)
      if (!still()) return false
      const up = join(this.#folder, UP)
      const outcome = join(this.#folder, OUTCOME)
      rmSync(up, { force: true })
      rmSync(outcome, { force: true })
      // Noted first: whatever happens from here, the next start sees to it.
      const tried = { ...staged, helper: null, at: Date.now() }
      this.#save({ staged: null, tried })
      const { command, args } = place.replacement(path, { version: staged.version, up, outcome })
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
        this.#note({ tried: { ...tried, helper: helper.pid! } })
      } finally {
        closeSync(output)
      }
      return true
    } catch (error) {
      console.error('the app cannot be replaced', error)
      if (error instanceof Unusable) {
        this.#note({ staged: null, tried: null, refused: staged.shell })
      } else {
        this.#note({ staged, tried: null })
        this.#inTheWay(staged.shell)
      }
      return false
    }
  }

  /** The app shows its window, or was closed in good order after it opened: this version works. */
  up(): void {
    if (!existsSync(this.#folder)) return
    try {
      if (this.#onTrial) this.#save({ tried: null, refused: null, trouble: null })
      this.#onTrial = false
      writeFileSync(join(this.#folder, UP), this.#installed)
    } catch (error) {
      console.error('state', error)
    }
  }

  /** Deletes the version before, and downloads nothing goes on with. */
  async clean(): Promise<void> {
    if (this.#onTrial) return
    const keep = new Set(['state.json', UP, OUTCOME])
    if (this.ready) keep.add(this.#place!.name)
    for (const name of await readdir(this.#folder).catch(() => [])) {
      if (this.#unfinished && name.endsWith(PARTIAL)) continue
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

const PARTIAL = '.download'

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}
