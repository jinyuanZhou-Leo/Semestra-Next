import { createHash, type Hash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { setTimeout } from 'node:timers/promises'
import { extract } from 'tar'
import type { Pack } from './release.ts'

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>

export class DownloadFailed extends Error {}

async function hashSoFar(path: string, hash: Hash): Promise<number> {
  const size = await stat(path).then(
    (s) => s.size,
    () => 0,
  )
  if (size > 0) for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return size
}

/**
 * Downloads the archive to `path`, going on where an interrupted download stopped, and checks it
 * against the manifest. `onBytes` hears how much is there.
 */
export async function download(
  fetch: Fetch,
  url: string,
  pack: Pack,
  path: string,
  onBytes: (bytes: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  let hash = createHash('sha256')
  let have = await hashSoFar(path, hash)
  const restart = async () => {
    await rm(path, { force: true })
    hash = createHash('sha256')
    have = 0
  }
  if (have > pack.bytes) await restart()
  if (have < pack.bytes) {
    const headers: Record<string, string> = have > 0 ? { Range: `bytes=${have}-` } : {}
    // `no-store`: Chromium's cache would keep a second copy of it, all of it.
    const response = await fetch(url, { headers, cache: 'no-store', signal: signal ?? null })
    if (!response.ok || !response.body) throw new DownloadFailed(`${response.status} for ${url}`)
    if (have > 0 && response.status !== 206) await restart() // the server sends it from the start
    const counting = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        have += chunk.length
        if (have > pack.bytes) return done(new DownloadFailed('longer than the manifest says'))
        hash.update(chunk)
        onBytes(have)
        done(null, chunk)
      },
    })
    await pipeline(
      Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
      counting,
      createWriteStream(path, { flags: 'a' }),
      { signal },
    )
  }
  if (have !== pack.bytes) throw new DownloadFailed('cut short')
  if (hash.digest('hex') !== pack.sha256) {
    await rm(path, { force: true }) // going on from it would never come right
    throw new DownloadFailed('not the file the manifest names')
  }
}

async function* counted(
  path: string,
  onBytes: (bytes: number) => void,
  signal: AbortSignal | undefined,
) {
  let read = 0
  for await (const chunk of createReadStream(path)) {
    if (signal?.aborted) throw new Error('called off')
    yield chunk as Buffer
    onBytes((read += (chunk as Buffer).length))
  }
}

/**
 * Unpacks a `.tar.zst` into `directory`, which appears only once it is complete. `onBytes` hears
 * how much of the archive is done: with a virus scanner this takes longer than the download.
 */
export async function unpack(
  archive: string,
  directory: string,
  onBytes: (bytes: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  const partial = `${directory}.partial`
  await rm(partial, { recursive: true, force: true })
  await mkdir(partial, { recursive: true })
  const input = counted(archive, onBytes, signal)
  try {
    await extract({ input, file: archive, cwd: partial, strict: true, noMtime: true })
  } catch (error) {
    signal?.throwIfAborted()
    throw error
  }
  await rm(directory, { recursive: true, force: true })
  await renameWhenFree(partial, directory)
}

/** On Windows a virus scanner may still hold the new files open for a moment. */
async function renameWhenFree(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await rename(from, to)
    } catch (error) {
      if (attempt === 20 || process.platform !== 'win32') throw error
      await setTimeout(250)
    }
  }
}
