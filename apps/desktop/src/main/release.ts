import { verify } from 'node:crypto'
import { BRIDGE_PROTOCOL } from '@semestra/desktop-bridge'
import { gt, valid } from 'semver'

/**
 * A published version of Semestra (M19 §5): `desktop.json`, signed with Semestra's own key,
 * names the archives it is made of with their hashes. So the signature covers everything the
 * app downloads and runs, wherever it was downloaded from.
 */

export interface Pack {
  /** The file's name among the release's files. */
  file: string
  sha256: string
  bytes: number
}

/** What this computer needs of a release. Kept in `state.json`. */
export interface Release {
  version: string
  /** The web app and the server's code: the same for every computer, new in every release. */
  app: Pack
  /** Python and the libraries the server uses. */
  runtime: Pack
  /** The libraries for local OCR and embedding; null where there are none for the computer. */
  localAi: Pack | null
}

export type Offer = {
  version: string
  /** The version in which the app itself last changed (Electron, this code). */
  shell: string
  /** null: it needs a newer app than this one, or has nothing for this kind of computer. */
  release: Release | null
  /** The app itself, as this kind of computer takes it; null when there is none to be had. */
  own: Pack | null
}

export class BadManifest extends Error {}

const SHA256 = /^[0-9a-f]{64}$/
const FILE = /^[\w][\w.-]*$/

function fields(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) throw new BadManifest('not an object')
  return value as Record<string, unknown>
}

function pack(value: unknown): Pack {
  const { file, sha256, bytes } = fields(value)
  if (typeof file !== 'string' || !FILE.test(file)) throw new BadManifest('file')
  if (typeof sha256 !== 'string' || !SHA256.test(sha256)) throw new BadManifest('sha256')
  if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes <= 0) {
    throw new BadManifest('bytes')
  }
  return { file, sha256, bytes }
}

/** `target` is `<platform>-<arch>`, e.g. `darwin-arm64`. Throws unless the signature is right. */
export function readManifest(
  raw: Buffer,
  signature: string,
  publicKey: string,
  target: string,
): Offer {
  if (!verify(null, raw, publicKey, Buffer.from(signature.trim(), 'base64'))) {
    throw new BadManifest('signature')
  }
  const manifest = fields(JSON.parse(raw.toString('utf8')))
  const version = manifest.version
  if (typeof version !== 'string' || !valid(version)) throw new BadManifest('version')
  const shell = manifest.shell
  if (typeof shell !== 'string' || !valid(shell)) throw new BadManifest('shell')
  const parts = fields(manifest.targets)[target]
  if (parts === undefined) return { version, shell, release: null, own: null }
  const { runtime, localAi, shell: file } = fields(parts)
  // Read whatever the protocol: a newer app is what brings a newer one.
  const own = file == null ? null : pack(file)
  if (manifest.protocol !== BRIDGE_PROTOCOL) return { version, shell, release: null, own }
  return {
    version,
    shell,
    own,
    release: {
      version,
      app: pack(manifest.app),
      runtime: pack(runtime),
      localAi: localAi == null ? null : pack(localAi),
    },
  }
}

/** Never back to an older version: its server refuses the newer data. */
export function isNewer(version: string, than: string): boolean {
  return gt(version, than)
}
