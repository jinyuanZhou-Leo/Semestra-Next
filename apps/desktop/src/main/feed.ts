import type { Components, Kind } from './components.ts'
import type { Fetch } from './download.ts'
import { readManifest, type Offer, type Pack, type Release } from './release.ts'

const MANIFEST = 'desktop.json'

/**
 * Where releases are published (M19 §5), laid out like GitHub's: `latest/download/…`,
 * `download/v…/…`.
 */
export class Feed {
  readonly #url: string
  readonly #publicKey: string
  readonly #fetch: Fetch
  readonly #target: string

  constructor(url: string, publicKey: string, fetch: Fetch, target: string) {
    this.#url = url
    this.#publicKey = publicKey
    this.#fetch = fetch
    this.#target = target
  }

  /** The page where a user downloads the app itself. */
  get installerUrl(): string {
    return `${this.#url}/latest`
  }

  async #read(name: string, signal?: AbortSignal): Promise<Buffer> {
    const url = `${this.#url}/latest/download/${name}`
    const response = await this.#fetch(url, { cache: 'no-store', signal: signal ?? null })
    if (!response.ok) throw new Error(`${response.status} for ${url}`)
    return Buffer.from(await response.arrayBuffer())
  }

  async latest(signal?: AbortSignal): Promise<Offer> {
    const [raw, signature] = await Promise.all([
      this.#read(MANIFEST, signal),
      this.#read(`${MANIFEST}.sig`, signal),
    ])
    return readManifest(raw, signature.toString('utf8'), this.#publicKey, this.#target)
  }

  /** Downloads into `components` what is missing of these parts of the release. */
  install(
    release: Release,
    kinds: readonly Kind[],
    components: Components,
    onProgress: (share: number) => void,
    options: { signal?: AbortSignal; again?: boolean } = {},
  ): Promise<void> {
    const parts = kinds.flatMap((kind) => {
      const pack = release[kind]
      return pack ? [[kind, pack] as const] : []
    })
    const url = (pack: Pack) => `${this.#url}/download/v${release.version}/${pack.file}`
    return components.install(parts, this.#fetch, url, onProgress, options)
  }
}
