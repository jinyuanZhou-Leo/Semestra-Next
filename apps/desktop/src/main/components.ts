import { existsSync } from 'node:fs'
import { mkdir, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { download, unpack, type Fetch } from './download.ts'
import { readJson, writeJson } from './files.ts'
import type { Pack, Release } from './release.ts'

/**
 * The parts of Semestra on this computer, outside the app itself (M19 §5): each archive unpacked
 * in a directory named for its hash, so versions share what did not change, and `state.json`
 * saying which release runs.
 */

interface State {
  current: Release | null
  /** Downloaded; takes over at the next start. */
  next: Release | null
  /** A version that did not start here: not downloaded again. */
  refused: string | null
  /** The development build it is of (`pack/installer.ts`); null for releases. */
  build: string | null
}

export type Kind = 'app' | 'runtime' | 'localAi'

const NO_STATE: State = { current: null, next: null, refused: null, build: null }

export class Components {
  readonly #root: string
  readonly #statePath: string
  #state: State

  /** Builds of the same version differ, so another `build` begins anew with its own release. */
  constructor(root: string, build: string | null = null) {
    this.#root = root
    this.#statePath = join(root, 'state.json')
    const saved = { ...NO_STATE, ...(readJson(this.#statePath) as Partial<State> | null) }
    this.#state = saved.build === build ? saved : { ...NO_STATE, build }
  }

  get current(): Release | null {
    return this.#state.current
  }

  get next(): Release | null {
    return this.#state.next
  }

  get refused(): string | null {
    return this.#state.refused
  }

  /** Where a part of a release is (or goes). Short: Windows limits the length of paths. */
  directory(kind: Kind, pack: Pack): string {
    return join(this.#root, `${kind.toLowerCase()}-${pack.sha256.slice(0, 12)}`)
  }

  has(kind: Kind, pack: Pack | null): boolean {
    return pack !== null && existsSync(this.directory(kind, pack))
  }

  /** Whether all of the release is here. It starts without the local AI libraries. */
  complete(release: Release): boolean {
    return this.has('app', release.app) && this.has('runtime', release.runtime)
  }

  /**
   * Downloads the parts that are missing; with `again`, all of them, in case what is here was
   * damaged. `onProgress` hears the share done, from 0 to 1. Not while another install or
   * `clean` runs: they work on the same files.
   */
  async install(
    parts: readonly (readonly [Kind, Pack])[],
    fetch: Fetch,
    url: (pack: Pack) => string,
    onProgress: (share: number) => void,
    { signal, again = false }: { signal?: AbortSignal; again?: boolean } = {},
  ): Promise<void> {
    const missing = parts.filter(([kind, pack]) => again || !this.has(kind, pack))
    // Half of the way is the download, the other half unpacking it.
    const total = missing.reduce((sum, [, pack]) => sum + 2 * pack.bytes, 0)
    await mkdir(this.#root, { recursive: true })
    let done = 0
    for (const [kind, pack] of missing) {
      const archive = join(this.#root, pack.sha256.slice(0, 12) + '.download')
      const report = (bytes: number) => onProgress((done + bytes) / total)
      await download(fetch, url(pack), pack, archive, report, signal)
      const started = Date.now()
      const unpacked = (bytes: number) => report(pack.bytes + bytes)
      await unpack(archive, this.directory(kind, pack), unpacked, signal)
      console.error(`unpacked ${pack.file} in ${Date.now() - started} ms`)
      await rm(archive, { force: true })
      done += 2 * pack.bytes
    }
  }

  #save(change: Partial<State>): void {
    this.#state = { ...this.#state, ...change }
    writeJson(this.#statePath, this.#state)
  }

  planNext(release: Release | null): void {
    this.#save({ next: release })
  }

  /** The release started: it is the one from now on. */
  started(release: Release): void {
    this.#save({
      current: release,
      next: this.next?.version === release.version ? null : this.next,
    })
  }

  refuse(version: string): void {
    this.#save({ next: null, refused: version })
  }

  /**
   * Deletes what no release here needs. What cannot go yet (on Windows, a library a process
   * still has open) goes the next time.
   */
  async clean(keepLocalAi: boolean): Promise<void> {
    const keep = new Set<string>()
    for (const release of [this.current, this.next]) {
      if (!release) continue
      keep.add(this.directory('app', release.app))
      keep.add(this.directory('runtime', release.runtime))
      if (keepLocalAi && release.localAi) keep.add(this.directory('localAi', release.localAi))
    }
    for (const name of await readdir(this.#root).catch(() => [])) {
      const path = join(this.#root, name)
      if ((/^(app|runtime|localai)-/.test(name) && !keep.has(path)) || name.endsWith('.download')) {
        await rm(path, { recursive: true, force: true }).catch((error: unknown) =>
          console.error('still in use', error),
        )
      }
    }
  }
}
