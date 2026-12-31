import { generateKeyPairSync } from 'node:crypto'
import { cpSync, createReadStream, globSync, linkSync, mkdirSync, mkdtempSync } from 'node:fs'
import { readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { create, extract } from 'tar'
import { manifest, writeSigned } from '../pack/manifest.ts'

/** A place to publish releases to, laid out like GitHub's, with the packs of this computer. */

const PACKS = join(import.meta.dirname, '../out/packs')
const { version: VERSION } = JSON.parse(
  readFileSync(join(import.meta.dirname, '../package.json'), 'utf8'),
) as { version: string }

const pair = generateKeyPairSync('ed25519')

export class Feed {
  readonly folder = mkdtempSync(join(tmpdir(), 'semestra-feed-'))
  readonly publicKey = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString()
  /** The version built from this repository. */
  readonly version = VERSION
  /** The archives asked for. */
  readonly asked: string[] = []
  url = ''
  #latest = ''
  readonly #server = createServer((request, response) => {
    const name = basename(request.url!)
    const version = /\/download\/v([^/]+)\//.exec(request.url!)?.[1] ?? this.#latest
    const path = join(this.folder, version, name)
    if (!statSync(path, { throwIfNoEntry: false })) return void response.writeHead(404).end()
    if (name.endsWith('.zst')) this.asked.push(name)
    response.writeHead(200, { 'content-length': statSync(path).size })
    createReadStream(path).pipe(response)
  })

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.#server.listen(0, '127.0.0.1', resolve))
    this.url = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`
  }

  stop(): void {
    this.#server.close()
  }

  /**
   * Publishes a version as the latest one: this repository's, with `change` made to its code. With
   * `own`, a folder with the installers of that version, the app itself is new as well.
   */
  async publish(version: string, change?: (api: string) => void, own?: string): Promise<void> {
    const to = join(this.folder, version)
    mkdirSync(to)
    for (const pack of globSync(['runtime-*', 'local-ai-*'], { cwd: PACKS })) {
      try {
        linkSync(join(PACKS, pack), join(to, pack))
      } catch {
        cpSync(join(PACKS, pack), join(to, pack)) // on another disk
      }
    }
    const app = join(this.folder, `app-${version}`)
    mkdirSync(app)
    await extract({ file: join(PACKS, `app-${VERSION}.tar.zst`), cwd: app })
    // Named with the version as Python writes it.
    const code = join(app, 'api/src')
    const [made] = globSync('semestra_api-*.dist-info', { cwd: code })
    const info = join(code, `semestra_api-${version}.dist-info`)
    if (join(code, made!) !== info) renameSync(join(code, made!), info)
    const metadata = `Metadata-Version: 2.1\nName: semestra-api\nVersion: ${version}\n`
    writeFileSync(join(info, 'METADATA'), metadata)
    change?.(join(app, 'api'))
    await create({ file: join(to, `app-${version}.tar.zst`), cwd: app, zstd: true }, ['.'])
    const key = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    if (own)
      for (const file of globSync('Semestra-*', { cwd: own }))
        cpSync(join(own, file), join(to, file))
    const last = { shell: VERSION, shellHash: 'test' }
    writeSigned(to, manifest(to, version, own ? 'changed' : 'test', last), key)
    this.#latest = version
  }
}
