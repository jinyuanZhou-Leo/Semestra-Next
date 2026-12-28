import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { mkdtempSync, readdirSync, readFileSync, statSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { BRIDGE_PROTOCOL } from '@semestra/desktop-bridge'
import { create } from 'tar'
import type { Pack } from './release.ts'

/** For the tests: releases on a server of their own, laid out like the real ones. */

const pair = generateKeyPairSync('ed25519')
export const publicKey = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString()

export function signed(manifest: unknown): { raw: Buffer; signature: string } {
  const raw = Buffer.from(JSON.stringify(manifest))
  return { raw, signature: sign(null, raw, pair.privateKey).toString('base64') }
}

export function newFolder(): string {
  // Named the way people name things.
  return mkdtempSync(join(tmpdir(), 'semestra 课程 1%-'))
}

export class Releases {
  readonly folder = newFolder()
  /** The paths asked for, with the range if any. */
  readonly asked: string[] = []
  /** The connection is lost after this many bytes of a file with this in its path, once. */
  cut: { path: string; bytes: number } | null = null
  #server: Server
  url = ''

  constructor() {
    this.#server = createServer((request, response) => {
      const range = /bytes=(\d+)-/.exec(request.headers.range ?? '')
      this.asked.push(`${request.url}${range ? ` from ${range[1]}` : ''}`)
      const path = join(this.folder, request.url!)
      if (!statSync(path, { throwIfNoEntry: false })) return void response.writeHead(404).end()
      const body = readFileSync(path).subarray(Number(range?.[1] ?? 0))
      response.writeHead(range ? 206 : 200, { 'content-length': body.length })
      if (this.cut && request.url!.includes(this.cut.path)) {
        const { bytes } = this.cut
        this.cut = null
        return void response.write(body.subarray(0, bytes), () => response.destroy())
      }
      response.end(body)
    })
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.#server.listen(0, '127.0.0.1', resolve))
    this.url = `http://127.0.0.1:${(this.#server.address() as { port: number }).port}`
  }

  stop(): void {
    this.#server.close()
  }

  /** Packs the files into an archive of the version. */
  async pack(version: string, file: string, files: Record<string, string>): Promise<Pack> {
    const from = newFolder()
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(from, name)), { recursive: true })
      writeFileSync(join(from, name), text)
    }
    const path = join(this.folder, `download/v${version}`, file)
    mkdirSync(dirname(path), { recursive: true })
    // The same files give the same bytes, as in `packs.py`.
    const mtime = new Date(0)
    await create({ file: path, cwd: from, zstd: true, portable: true, mtime }, readdirSync(from))
    const body = readFileSync(path)
    return { file, bytes: body.length, sha256: createHash('sha256').update(body).digest('hex') }
  }

  /** Adds a file to the version as it is. */
  async file(version: string, file: string, body: string): Promise<Pack> {
    const path = join(this.folder, `download/v${version}`, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, body)
    const sha256 = createHash('sha256').update(body).digest('hex')
    return { file, bytes: Buffer.byteLength(body), sha256 }
  }

  /** Publishes the version as the latest. */
  async publish(
    version: string,
    change: Record<string, unknown> = {},
    { localAi: libraries = 'onnx' } = {},
  ): Promise<void> {
    const app = await this.pack(version, 'app.tar.zst', { 'web/index.html': version })
    const runtime = await this.pack(version, 'runtime.tar.zst', { 'bin/python3': 'python' })
    const localAi = await this.pack(version, 'local-ai.tar.zst', { 'onnx.py': libraries })
    const own = await this.file(version, 'app-itself', `the app ${version}`)
    const targets = { test: { runtime, localAi, shell: own } }
    const manifest = { version, shell: '1.0.0', protocol: BRIDGE_PROTOCOL, app, targets, ...change }
    const { raw, signature } = signed(manifest)
    mkdirSync(join(this.folder, 'latest/download'), { recursive: true })
    writeFileSync(join(this.folder, 'latest/download/desktop.json'), raw)
    writeFileSync(join(this.folder, 'latest/download/desktop.json.sig'), signature)
  }
}
