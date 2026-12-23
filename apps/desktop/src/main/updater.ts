import type { UpdateState } from '@semestra/desktop-bridge'
import type { Components, Kind } from './components.ts'
import type { Fetch } from './download.ts'
import { isNewer, readManifest, type Offer, type Pack, type Release } from './release.ts'

/**
 * Finds and downloads new versions of Semestra (M19 §5). Nothing here changes what runs: a
 * downloaded version waits as `components.next` for the next start.
 */

/** Where releases are published, laid out like GitHub's: `latest/download/…`, `download/v…/…`. */
export interface Feed {
  url: string
  publicKey: string
}

export class NeedsInstaller extends Error {
  readonly version: string

  constructor(version: string) {
    super(`${version} needs a newer app`)
    this.version = version
  }
}

const MANIFEST = 'desktop.json'

export class Updater {
  readonly #feed: Feed
  readonly #components: Components
  readonly #fetch: Fetch
  readonly #target: string
  readonly #onState: (state: UpdateState) => void
  /** The version in which the app itself last changed, once a check has said. */
  shell: string | null = null
  #running: Promise<void> | null = null

  constructor(
    feed: Feed,
    components: Components,
    fetch: Fetch,
    target: string,
    onState: (state: UpdateState) => void,
  ) {
    this.#feed = feed
    this.#components = components
    this.#fetch = fetch
    this.#target = target
    this.#onState = onState
  }

  async #read(name: string): Promise<Buffer> {
    const url = `${this.#feed.url}/latest/download/${name}`
    const response = await this.#fetch(url, { cache: 'no-store' })
    if (!response.ok) throw new Error(`${response.status} for ${url}`)
    return Buffer.from(await response.arrayBuffer())
  }

  async latest(): Promise<Offer> {
    const [raw, signature] = await Promise.all([
      this.#read(MANIFEST),
      this.#read(`${MANIFEST}.sig`),
    ])
    return readManifest(raw, signature.toString('utf8'), this.#feed.publicKey, this.#target)
  }

  /** Downloads what is missing of the release's parts. */
  async download(
    release: Release,
    localAi: boolean,
    onProgress: (share: number) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const parts: (readonly [Kind, Pack])[] = [
      ['app', release.app],
      ['runtime', release.runtime],
    ]
    if (localAi && release.localAi) parts.push(['localAi', release.localAi])
    const url = (pack: Pack) => `${this.#feed.url}/download/v${release.version}/${pack.file}`
    await this.#components.install(parts, this.#fetch, url, onProgress, signal)
  }

  /** The newest version, for a computer that has none yet. */
  async first(localAi: boolean, onProgress: (share: number) => void): Promise<Release> {
    const offer = await this.latest()
    if (!offer.release) throw new NeedsInstaller(offer.version)
    await this.download(offer.release, localAi, onProgress)
    return offer.release
  }

  /** Looks for a newer version and downloads it. One at a time; never throws. */
  check(localAi: boolean, installerUrl: string): Promise<void> {
    this.#running ??= this.#check(localAi, installerUrl).finally(() => (this.#running = null))
    return this.#running
  }

  async #check(localAi: boolean, installerUrl: string): Promise<void> {
    const { current, next, refused } = this.#components
    if (next) return this.#onState({ status: 'ready', version: next.version })
    this.#onState({ status: 'checking' })
    try {
      const { version, shell, release } = await this.latest()
      this.shell = shell
      if ((current && !isNewer(version, current.version)) || version === refused) {
        return this.#onState({ status: 'none' })
      }
      if (!release) {
        return this.#onState({ status: 'installer', version, url: installerUrl })
      }
      const report = (progress: number) =>
        this.#onState({ status: 'downloading', version, progress })
      report(0)
      await this.download(release, localAi, report)
      this.#components.planNext(release)
      this.#onState({ status: 'ready', version })
    } catch (error) {
      console.error('update', error)
      this.#onState({ status: 'failed' })
    }
  }
}
