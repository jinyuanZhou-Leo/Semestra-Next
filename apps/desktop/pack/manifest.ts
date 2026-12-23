/**
 * Writes and signs `desktop.json`, which names everything a release is made of (M19 §5):
 *
 *     DESKTOP_RELEASE_KEY=… node pack/manifest.ts <folder> <version> [<the last desktop.json>]
 *
 * `folder` holds what `packs.py` wrote; `node build.mjs` comes first.
 */
import { createHash, createPublicKey, sign } from 'node:crypto'
import { globSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BRIDGE_PROTOCOL } from '../../../packages/desktop-bridge/src/index.ts'

const here = join(import.meta.dirname, '..')

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')

function pack(folder: string, file: string) {
  const data = readFileSync(join(folder, file))
  return { file, sha256: sha256(data), bytes: data.length }
}

/** Changes when the installers have to be downloaded again: this package's code, or Electron. */
export function shellHash(): string {
  const { electron, 'electron-builder': builder } = JSON.parse(
    readFileSync(join(here, 'package.json'), 'utf8'),
  ).devDependencies as Record<string, string>
  const files = globSync(['dist/**/*.*', 'assets/*', 'electron-builder.yml'], { cwd: here })
    .filter((file) => !file.endsWith('.map'))
    .toSorted()
    .map((file) => `${file.replaceAll('\\', '/')} ${sha256(readFileSync(join(here, file)))}`)
  return sha256([`electron ${electron}`, `builder ${builder}`, ...files].join('\n'))
}

interface Shell {
  shell: string
  shellHash: string
}

export function manifest(folder: string, version: string, hash: string, last: Shell | null) {
  const targets = globSync('runtime-*.tar.zst', { cwd: folder })
    .toSorted()
    .map((file) => {
      const target = file.slice('runtime-'.length, -'.tar.zst'.length)
      const parts = {
        runtime: pack(folder, file),
        localAi: pack(folder, `local-ai-${target}.tar.zst`),
      }
      return [target, parts] as const
    })
  if (targets.length === 0) throw new Error(`no runtime packs in ${folder}`)
  return {
    version,
    /** The version in which the app itself last changed; older ones offer the new installer. */
    shell: last?.shellHash === hash ? last.shell : version,
    shellHash: hash,
    protocol: BRIDGE_PROTOCOL,
    app: pack(folder, `app-${version}.tar.zst`),
    targets: Object.fromEntries(targets),
  }
}

export function writeSigned(folder: string, content: unknown, privateKey: string): void {
  const raw = Buffer.from(JSON.stringify(content, null, 2))
  writeFileSync(join(folder, 'desktop.json'), raw)
  writeFileSync(
    join(folder, 'desktop.json.sig'),
    sign(null, raw, privateKey).toString('base64') + '\n',
  )
}

if (import.meta.main) {
  const [folder, version, last] = process.argv.slice(2)
  const key = process.env.DESKTOP_RELEASE_KEY
  if (!folder || !version || !key) throw new Error('see the top of this file')
  const own = createPublicKey(key).export({ type: 'spki', format: 'pem' }).toString()
  if (own.trim() !== readFileSync(join(here, 'release-key.pub'), 'utf8').trim()) {
    throw new Error('DESKTOP_RELEASE_KEY is not the key the app trusts (release-key.pub)')
  }
  const previous = last ? (JSON.parse(readFileSync(last, 'utf8')) as Shell) : null
  const content = manifest(folder, version, shellHash(), previous)
  writeSigned(folder, content, key)
  console.log(`Semestra ${version}; the app itself last changed in ${content.shell}`)
}
