/**
 * Writes and signs `desktop.json`, which names everything a release is made of (M19 §5):
 *
 *     DESKTOP_RELEASE_KEY=… node pack/manifest.ts <folder> <version> <shell hash> [<last desktop.json>]
 *
 * `folder` holds what `packs.py` wrote and the installers, the shell hash is what `shell-hash.ts` printed. Imports
 * nothing that has to be installed: no package's code runs where the key is.
 */
import { createHash, createPublicKey, sign } from 'node:crypto'
import { existsSync, globSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BRIDGE_PROTOCOL } from '../../../packages/desktop-bridge/src/index.ts'

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')

function pack(folder: string, file: string) {
  const data = readFileSync(join(folder, file))
  return { file, sha256: sha256(data), bytes: data.length }
}

/** The app itself, for the apps that put a new version in their own place. */
const INSTALLED: Record<string, string> = {
  'darwin-arm64': 'Semestra-mac-arm64.zip',
  'win32-x64': 'Semestra-win-x64.exe',
  'linux-x64': 'Semestra-linux-x86_64.AppImage',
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
      const app = INSTALLED[target]
      const parts = {
        runtime: pack(folder, file),
        localAi: pack(folder, `local-ai-${target}.tar.zst`),
        // Not in the builds and tests that have no installers.
        shell: app && existsSync(join(folder, app)) ? pack(folder, app) : null,
      }
      return [target, parts] as const
    })
  if (targets.length === 0) throw new Error(`no runtime packs in ${folder}`)
  return {
    version,
    /** The version in which the app itself last changed; older ones take the new one. */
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
  const [folder, version, hash, last] = process.argv.slice(2)
  const key = process.env.DESKTOP_RELEASE_KEY
  if (!folder || !version || !hash || !key) throw new Error('see the top of this file')
  const own = createPublicKey(key).export({ type: 'spki', format: 'pem' }).toString()
  const trusted = readFileSync(join(import.meta.dirname, '../release-key.pub'), 'utf8')
  if (own.trim() !== trusted.trim()) {
    throw new Error('DESKTOP_RELEASE_KEY is not the key the app trusts (release-key.pub)')
  }
  const previous = last ? (JSON.parse(readFileSync(last, 'utf8')) as Shell) : null
  const content = manifest(folder, version, hash, previous)
  for (const [target, { shell }] of Object.entries(content.targets)) {
    if (!shell) throw new Error(`${folder} has no ${INSTALLED[target]}`)
  }
  writeSigned(folder, content, key)
  console.log(`Semestra ${version}; the app itself last changed in ${content.shell}`)
}
