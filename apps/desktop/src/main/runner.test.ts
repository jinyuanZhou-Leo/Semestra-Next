import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { UpdateState } from '@semestra/desktop-bridge'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  type Backend,
  BackendFailed,
  type Connections,
  type Failure,
  type Layout,
  type Listener,
} from './backend.ts'
import { Components } from './components.ts'
import { download } from './download.ts'
import { Feed } from './feed.ts'
import { newFolder, publicKey, Releases } from './fixtures.ts'
import { OwnUpdate } from './own-update.ts'
import type { Place } from './place.ts'
import { BadManifest } from './release.ts'
import { Runner, type StartBackend } from './runner.ts'

/** The real downloads and files; only the server is a stand-in. */

let releases: Releases
let root: string
let live: Server[]
/** The versions whose servers were started, in order. */
let started: string[]
/** What the window was told, in order. */
let shown: string[]
let updates: UpdateState[]
/** Why a version's server does not come up. */
let fails: Record<string, Failure>
let preferences: {
  localAi: boolean
  setLocalAi(on: boolean): void
  connections: Connections
}
/** A port another program has. */
const TAKEN = 1

class Server {
  readonly channel = { port: 1, key: 'k' }
  readonly #end = Promise.withResolvers<void>()
  readonly ended = this.#end.promise
  readonly layout: Layout
  readonly #listener: Listener
  connections: Connections = null

  constructor(layout: Layout, connections: Connections, listener: Listener) {
    this.layout = layout
    this.#listener = listener
    if (connections) void this.setConnections(connections)
    live.push(this)
  }

  async setConnections(connections: Connections): Promise<void> {
    this.connections = connections
    const answer = connections?.port === TAKEN ? 'port_in_use' : connections ? 'on' : 'off'
    this.#listener.onConnections(answer)
  }

  crash(): void {
    live.splice(live.indexOf(this), 1)
    this.#end.resolve()
  }

  stop(): Promise<void> {
    if (live.includes(this)) this.crash()
    return this.ended
  }
}

const startServer: StartBackend = (layout, connections, listener) => {
  const version = readFileSync(join(layout.web, 'index.html'), 'utf8')
  started.push(version)
  const failure = fails[version]
  return failure
    ? Promise.reject(new BackendFailed(failure))
    : Promise.resolve(new Server(layout, connections, listener) as unknown as Backend)
}

beforeEach(async () => {
  releases = new Releases()
  await releases.start()
  root = newFolder()
  live = []
  started = []
  shown = []
  updates = []
  fails = {}
  preferences = {
    localAi: false,
    setLocalAi(on) {
      this.localAi = on
    },
    connections: null,
  }
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(() => releases.stop())

const feed = (target = 'test') => new Feed(releases.url, publicKey, fetch, target)

/** An app that takes a new version as the file it is. */
const place: Place = {
  name: 'staged',
  isFile: true,
  prepare: async (download, staged) => renameSync(download, staged),
  replacement: () => ({ command: process.execPath, args: ['--version'] }),
}
/** Version 1.0.0 of the app itself, as in what `Releases` publishes. */
const newOwn = (where: Place | null = place) => new OwnUpdate(join(root, 'own'), where, '1.0.0')

function newRunner(components = new Components(root), start = startServer, own = newOwn()): Runner {
  const runner: Runner = new Runner(
    components,
    feed(),
    preferences,
    start,
    {
      page: (_web, anew) => shown.push(anew ? 'page' : 'same page'),
      progress: (step) => {
        if (shown.at(-1) !== step) shown.push(step)
      },
      failed: (failure) => shown.push(failure),
      ready: () => shown.push('ready'),
      changed: () => updates.push(runner.update),
    },
    own,
  )
  return runner
}

/** Semestra running as `version`, with nothing left to do. */
async function running(version: string, components?: Components): Promise<Runner> {
  await releases.publish(version)
  const runner = newRunner(components)
  await runner.launch()
  await runner.check()
  started.length = shown.length = updates.length = releases.asked.length = 0
  return runner
}

/** Makes the next download take until it is called off, and a moment more. */
function stuck(components: Components): { going: boolean } {
  const state = { going: false }
  vi.spyOn(components, 'install').mockImplementationOnce(
    (_parts, _fetch, _url, _onProgress, { signal } = {}) =>
      new Promise((_resolve, reject) => {
        state.going = true
        signal!.addEventListener('abort', () =>
          setTimeout(() => {
            state.going = false
            reject(signal!.reason as Error)
          }, 20),
        )
      }),
  )
  return state
}

const downloads = () => releases.asked.filter((path) => path.startsWith('/download'))
const folders = (kind: string) => readdirSync(root).filter((name) => name.startsWith(`${kind}-`))

// --- downloading and moving on ----------------------------------------------------------------

test('the first start downloads the latest version, the next one uses what is here', async () => {
  await releases.publish('1.0.0')
  const runner = newRunner()
  await runner.launch()
  expect(shown).toEqual(['downloading', 'page', 'ready'])
  expect(await runner.channel).toEqual({ port: 1, key: 'k' })
  expect(runner.localAi).toMatchObject({ status: 'off' })
  await runner.close()
  expect(live).toEqual([])

  releases.asked.length = 0
  const later = newRunner()
  await later.launch()
  await later.check()
  expect(started).toEqual(['1.0.0', '1.0.0'])
  expect(downloads()).toEqual([])
})

test('the share done goes up to the whole, over all that is downloaded', async () => {
  await releases.publish('1.0.0')
  const { release } = await feed().latest()
  const shares: number[] = []
  const components = new Components(root)
  await feed().install(release!, ['app', 'runtime'], components, (share) => shares.push(share))
  expect(shares).toEqual(shares.toSorted((a, b) => a - b))
  expect(shares.at(-1)).toBe(1)
})

test('a new version waits for the restart and shares what did not change', async () => {
  const runner = await running('1.0.0')
  await releases.publish('1.1.0')
  await runner.check()
  expect(runner.update).toEqual({ status: 'ready', version: '1.1.0' })
  expect(runner.version).toBe('1.0.0')
  // The Python is the same: only the app's own part was downloaded.
  expect(downloads()).toEqual(['/download/v1.1.0/app.tar.zst'])

  await runner.restart()
  await runner.check()
  expect(runner.version).toBe('1.1.0')
  expect(live).toHaveLength(1)
  expect(folders('app')).toHaveLength(1)
})

test('a development build starts with its own code, though another build had the same version', async () => {
  const runner = await running('1.0.0', new Components(root, 'one'))
  await runner.close()
  const files = { 'web/index.html': 'changed code' }
  const app = await releases.pack('1.0.0', 'app-two.tar.zst', files)
  await releases.publish('1.0.0', { app })
  await newRunner(new Components(root, 'two')).launch()
  expect(started).toEqual(['changed code'])
  // The Python is the one that was here.
  expect(downloads()).toEqual(['/download/v1.0.0/app-two.tar.zst'])
})

test('nothing is downloaded again when this is the latest version, or an older one is published', async () => {
  const runner = await running('1.1.0')
  await runner.check()
  await releases.publish('1.0.0')
  await runner.check()
  expect(updates.map(({ status }) => status)).toEqual(['checking', 'none', 'checking', 'none'])
})

test('a check asked for while old versions are deleted looks once that is done', async () => {
  const components = new Components(root)
  const runner = await running('1.0.0', components)
  const deleting = Promise.withResolvers<void>()
  const cleaning = vi.spyOn(components, 'clean').mockReturnValueOnce(deleting.promise)
  void runner.check()
  await vi.waitFor(() => expect(cleaning).toHaveBeenCalled())
  await releases.publish('1.1.0')
  const asked = runner.check()
  expect(runner.update).toEqual({ status: 'checking' })
  deleting.resolve()
  await asked
  expect(runner.update).toEqual({ status: 'ready', version: '1.1.0' })
})

test('an update for a newer app sends the user to the installer', async () => {
  const runner = await running('1.0.0')
  await releases.publish('2.0.0', { protocol: 999 })
  await runner.check()
  expect(runner.update).toEqual({
    status: 'installer',
    version: '2.0.0',
    url: `${releases.url}/latest`,
  })
  root = newFolder()
  await newRunner().launch()
  expect(shown.at(-1)).toBe('installer')
})

test('a new version of the app itself comes with the rest, and also without it', async () => {
  let own = newOwn()
  await releases.publish('1.0.0')
  let runner = newRunner(undefined, undefined, own)
  await runner.launch()
  await releases.publish('1.1.0', { shell: '1.1.0' })
  await runner.check()
  expect(runner.update).toEqual({ status: 'ready', version: '1.1.0' })
  expect(own.ready).toBe('1.1.0')
  expect(new Components(root).next?.version).toBe('1.1.0')

  // Installed by hand meanwhile without the app itself, which the next check brings.
  rmSync(join(root, 'own'), { recursive: true })
  own = newOwn()
  runner = newRunner(undefined, undefined, own)
  await runner.launch()
  await runner.check()
  expect(runner.version).toBe('1.1.0')
  expect(runner.update).toEqual({ status: 'ready', version: '1.1.0' })
  expect(own.ready).toBe('1.1.0')
})

test('an update for a newer app brings that app first', async () => {
  const own = newOwn()
  await releases.publish('1.0.0')
  const runner = newRunner(undefined, undefined, own)
  await runner.launch()
  await releases.publish('2.0.0', { protocol: 999, shell: '2.0.0' })
  await runner.check()
  expect(runner.update).toEqual({ status: 'ready', version: '2.0.0' })
  expect(own.ready).toBe('2.0.0')
  expect(new Components(root).next).toBeNull()
})

test('without the app itself the rest of a version is still ready', async () => {
  const own = newOwn()
  await releases.publish('1.0.0')
  const runner = newRunner(undefined, undefined, own)
  await runner.launch()
  await releases.publish('1.1.0', { shell: '1.1.0' })
  rmSync(join(releases.folder, 'download/v1.1.0/app-itself'))
  await runner.check()
  expect(runner.update).toEqual({ status: 'ready', version: '1.1.0' })
  expect(own.ready).toBeNull()
})

test('the app itself goes on downloading where it was cut off, with the rest long ready', async () => {
  const own = newOwn()
  await releases.publish('1.0.0')
  const runner = newRunner(undefined, undefined, own)
  await runner.launch()
  await releases.publish('1.1.0', { shell: '1.1.0' })
  releases.cut = { path: 'app-itself', bytes: 5 }
  await runner.check()
  expect(runner.update).toEqual({ status: 'ready', version: '1.1.0' })
  expect(own.ready).toBeNull()
  const [part] = readdirSync(join(root, 'own')).filter((name) => name.endsWith('.download'))
  // How much of it reached the disk depends on the moment.
  writeFileSync(join(root, 'own', part!), 'the a')
  releases.asked.length = updates.length = 0
  await runner.check()
  expect(releases.asked).toContain('/download/v1.1.0/app-itself from 5')
  expect(own.ready).toBe('1.1.0')
  // The user can restart all the while.
  expect(updates.map(({ status }) => status)).not.toContain('downloading')
  expect(runner.update).toEqual({ status: 'ready', version: '1.1.0' })
})

test('a downloaded version that was damaged gives way to the newest', async () => {
  const runner = await running('1.0.0')
  await releases.publish('1.1.0')
  await runner.check()
  const { next } = new Components(root)
  rmSync(new Components(root).directory('app', next!.app), { recursive: true })
  await releases.publish('1.2.0')
  await runner.check()
  expect(runner.update).toEqual({ status: 'ready', version: '1.2.0' })
})

test('without a connection the first start says so and can be tried again', async () => {
  const runner = newRunner()
  await runner.launch()
  expect(shown).toEqual(['downloading', 'offline'])
  await releases.publish('1.0.0')
  await runner.launch()
  expect(runner.version).toBe('1.0.0')
})

// --- versions that do not come up -------------------------------------------------------------

test('a version that does not start gives way to the one before, and is not offered again', async () => {
  const runner = await running('1.0.0')
  await releases.publish('1.1.0')
  await runner.check()
  fails['1.1.0'] = 'upgrade_failed'
  await runner.restart()
  await runner.check()
  expect(started).toEqual(['1.1.0', '1.0.0'])
  expect(runner.rolledBack).toBe('1.1.0')
  expect(runner.update).toEqual({ status: 'none' })
  await releases.publish('1.1.1')
  await runner.check()
  expect(runner.update).toEqual({ status: 'ready', version: '1.1.1' })
})

test('a full disk is not held against the version', async () => {
  const runner = await running('1.0.0')
  await releases.publish('1.1.0')
  await runner.check()
  fails['1.1.0'] = 'disk_full'
  await runner.restart()
  expect(shown.at(-1)).toBe('disk_full')
  fails = {}
  await runner.launch()
  expect(runner.version).toBe('1.1.0')
  expect(runner.rolledBack).toBeNull()
})

test.each(['start_failed', 'data_too_new'] as const)(
  'trying again after "%s" gets the version that fixes it',
  async (failure) => {
    await (await running('1.0.0')).close()
    fails['1.0.0'] = failure
    const runner = newRunner()
    await runner.launch()
    expect(shown.at(-1)).toBe(failure)
    await releases.publish('1.0.1')
    await runner.launch()
    expect(runner.version).toBe('1.0.1')
  },
)

test('without a newer version, trying again gets a fresh copy, once', async () => {
  await (await running('1.0.0')).close()
  fails['1.0.0'] = 'start_failed'
  const runner = newRunner()
  await runner.launch()
  expect(downloads()).toEqual([])
  const index = join(root, folders('app')[0]!, 'web/index.html')
  rmSync(join(root, folders('runtime')[0]!, 'bin'), { recursive: true })
  await runner.launch()
  expect(downloads()).toHaveLength(2)
  expect(existsSync(join(root, folders('runtime')[0]!, 'bin/python3'))).toBe(true)
  expect(existsSync(index)).toBe(true)
  await runner.launch()
  expect(downloads()).toHaveLength(2)
  fails = {}
  releases.stop() // and without a connection it still tries what is here
  await runner.launch()
  expect(runner.version).toBe('1.0.0')
})

test('a part that was deleted is downloaded again', async () => {
  await (await running('1.0.0')).close()
  rmSync(join(root, folders('runtime')[0]!), { recursive: true })
  const runner = newRunner()
  await runner.launch()
  expect(runner.version).toBe('1.0.0')
  expect(downloads()).toEqual(['/download/v1.0.0/runtime.tar.zst'])
})

test('a version that answers has started, whatever goes wrong after that', async () => {
  const components = new Components(root)
  const runner = await running('1.0.0', components)
  await releases.publish('1.1.0')
  await runner.check()
  const full = Object.assign(new Error('full'), { code: 'ENOSPC' })
  vi.spyOn(components, 'started').mockImplementation(() => {
    throw full
  })
  vi.spyOn(components, 'clean').mockRejectedValue(Object.assign(new Error(), { code: 'EBUSY' }))
  await runner.restart()
  await runner.check()
  expect(started).toEqual(['1.1.0'])
  expect(shown).toEqual(['page', 'ready'])
  expect(live).toHaveLength(1)
  expect(runner.version).toBe('1.1.0')
  expect(components.refused).toBeNull()
})

// --- crashes and closing ----------------------------------------------------------------------

test('after a crash the same version runs again under the same page, not too often', async () => {
  const runner = await running('1.0.0')
  await releases.publish('1.1.0')
  await runner.check()
  for (let crash = 1; crash <= 3; crash += 1) {
    live[0]!.crash()
    await vi.waitFor(() => expect(live).toHaveLength(1))
    expect(await runner.channel).toBeTruthy()
  }
  expect(started).toEqual(['1.0.0', '1.0.0', '1.0.0'])
  expect(shown.filter((what) => what.includes('page'))).toEqual(Array(3).fill('same page'))
  live[0]!.crash()
  await vi.waitFor(() => expect(shown.at(-1)).toBe('start_failed'))
  expect(started).toHaveLength(3)
})

test('closing while a server starts waits until that one is gone too', async () => {
  await (await running('1.0.0')).close()
  let gone = false
  const slow: StartBackend = (_layout, _connections, _listener, signal) =>
    new Promise((_resolve, reject) =>
      signal.addEventListener('abort', () =>
        setTimeout(() => {
          gone = true
          reject(signal.reason as Error)
        }, 20),
      ),
    )
  const runner = newRunner(new Components(root), slow)
  void runner.launch()
  await vi.waitFor(() => expect(shown).toContain('page'))
  await runner.close()
  expect(gone).toBe(true)
  expect(shown).not.toContain('start_failed')
})

test('asking twice for a restart restarts once', async () => {
  const runner = await running('1.0.0')
  await Promise.all([runner.restart(), runner.restart(), runner.launch()])
  expect(started).toEqual(['1.0.0'])
  expect(live).toHaveLength(1)
})

test('a restart calls off a download, which goes on once Semestra runs again', async () => {
  const components = new Components(root)
  const runner = await running('1.0.0', components)
  await releases.publish('1.1.0')
  const downloading = stuck(components)
  void runner.check()
  await vi.waitFor(() => expect(downloading.going).toBe(true))
  const stopped = live[0]!.ended.then(() => downloading.going)
  await runner.restart()
  expect(await stopped).toBe(false)
  await runner.check()
  expect(runner.version).toBe('1.0.0')
  expect(runner.update).toEqual({ status: 'ready', version: '1.1.0' })
})

// --- other programs ---------------------------------------------------------------------------

test('what other programs may do applies at once, and to every server after that', async () => {
  const runner = await running('1.0.0')
  expect(live[0]!.connections).toBeNull()
  preferences.connections = { access: 'computer', port: TAKEN }
  await runner.applyConnections()
  expect(runner.portInUse).toBe(true)
  preferences.connections = { access: 'network', port: 16180 }
  await runner.applyConnections()
  expect(runner.portInUse).toBe(false)
  live[0]!.crash()
  await vi.waitFor(() => expect(live[0]?.connections).toEqual(preferences.connections))
})

test('changed while the server starts, it applies once that is there', async () => {
  await (await running('1.0.0')).close()
  const go = Promise.withResolvers<void>()
  const runner = newRunner(new Components(root), async (...given) => {
    await go.promise
    return startServer(...given)
  })
  const launched = runner.launch()
  await vi.waitFor(() => expect(shown).toContain('page'))
  preferences.connections = { access: 'computer', port: 16180 }
  const applied = runner.applyConnections()
  go.resolve()
  await Promise.all([launched, applied])
  expect(live[0]!.connections).toEqual({ access: 'computer', port: 16180 })
})

// --- local AI ---------------------------------------------------------------------------------

test('local AI is downloaded when it is turned on, used after a restart, deleted when off', async () => {
  const runner = await running('1.0.0')
  await runner.setLocalAi(true)
  await runner.check()
  expect(runner.localAi).toEqual({ status: 'ready' })
  await runner.restart()
  expect(runner.localAi).toEqual({ status: 'on' })
  expect(live[0]!.layout.localAi).toBe(join(root, folders('localai')[0]!))
  await runner.setLocalAi(false)
  await runner.check()
  expect(runner.localAi).toMatchObject({ status: 'off' })
  expect(live[0]!.layout.localAi).toBeNull()
  expect(folders('localai')).toEqual([])
})

test('turned on while an update waits, it is there for both versions', async () => {
  const runner = await running('1.0.0')
  await releases.publish('1.1.0', {}, { localAi: 'newer' })
  await runner.check()
  await runner.setLocalAi(true)
  await runner.check()
  expect(folders('localai')).toHaveLength(2)
  await runner.restart()
  expect([runner.version, runner.localAi.status]).toEqual(['1.1.0', 'on'])
})

test('turned on while an update is downloaded, it takes its turn', async () => {
  const components = new Components(root)
  const runner = await running('1.0.0', components)
  await releases.publish('1.1.0')
  const downloading = stuck(components)
  void runner.check()
  await vi.waitFor(() => expect(downloading.going).toBe(true))
  const turnedOn = runner.setLocalAi(true)
  const install = vi.spyOn(components, 'install').mockImplementationOnce((...of) => {
    expect(downloading.going).toBe(false)
    install.mockRestore()
    return components.install(...of)
  })
  await turnedOn
  await runner.check()
  expect(runner.update).toEqual({ status: 'ready', version: '1.1.0' })
  expect(runner.localAi).toEqual({ status: 'ready' })
})

test('local AI that cannot be downloaded is off again and says so', async () => {
  const runner = await running('1.0.0')
  rmSync(join(releases.folder, 'download/v1.0.0/local-ai.tar.zst'))
  await runner.setLocalAi(true)
  await runner.check()
  expect(runner.localAi).toMatchObject({ status: 'failed' })
  expect(preferences.localAi).toBe(false)

  // Not even that can be saved.
  const save = vi.spyOn(preferences, 'setLocalAi').mockImplementation((on) => {
    preferences.localAi = on
    if (!on) throw Object.assign(new Error('full'), { code: 'ENOSPC' })
  })
  await releases.publish('1.1.0')
  await runner.setLocalAi(true)
  await runner.check()
  expect(save).toHaveBeenCalledWith(false)
  expect(runner.update).toEqual({ status: 'ready', version: '1.1.0' })
  expect(runner.localAi).toMatchObject({ status: 'failed' })
})

// --- what is downloaded -----------------------------------------------------------------------

test('a manifest changed after it was signed is not used', async () => {
  await releases.publish('1.0.0')
  const path = join(releases.folder, 'latest/download/desktop.json')
  writeFileSync(path, readFileSync(path, 'utf8').replace('1.0.0', '1.0.1'))
  await expect(feed().latest()).rejects.toThrow(BadManifest)
})

test('an archive other than the one the manifest names is not unpacked', async () => {
  await releases.publish('1.0.0')
  const path = join(releases.folder, 'download/v1.0.0/app.tar.zst')
  const body = readFileSync(path)
  body[body.length - 1]! ^= 1
  writeFileSync(path, body)
  await newRunner().launch()
  expect(started).toEqual([])
  expect(readdirSync(root)).toEqual([])
})

test('an interrupted download goes on where it stopped', async () => {
  const pack = await releases.pack('1.0.0', 'app.tar.zst', { 'a.txt': 'text' })
  const whole = readFileSync(join(releases.folder, 'download/v1.0.0/app.tar.zst'))
  const path = join(root, basename(pack.file))
  writeFileSync(path, whole.subarray(0, 50))
  const url = `${releases.url}/download/v1.0.0/app.tar.zst`
  await download(fetch, url, pack, path, () => undefined)
  expect(releases.asked).toEqual(['/download/v1.0.0/app.tar.zst from 50'])
  expect(readFileSync(path)).toEqual(whole)
})

test('unpacking can be called off, and is done from the start the next time', async () => {
  const large = { 'large.bin': randomBytes(500_000).toString('base64') }
  const pack = await releases.pack('1.0.0', 'app.tar.zst', large)
  const components = new Components(root)
  const install = (onProgress: (share: number) => void, signal?: AbortSignal) => {
    const url = () => `${releases.url}/download/v1.0.0/app.tar.zst`
    return components.install([['app', pack]], fetch, url, onProgress, { signal })
  }
  const calledOff = new AbortController()
  const inHalf = (share: number) => share > 0.5 && calledOff.abort()
  await expect(install(inHalf, calledOff.signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(components.has('app', pack)).toBe(false)
  releases.asked.length = 0
  await install(() => undefined)
  expect(components.has('app', pack)).toBe(true)
  expect(releases.asked).toEqual([]) // the archive was still here
})

test('a download that fails keeps what it has, for the next try to go on with', async () => {
  const runner = await running('1.0.0')
  await releases.publish('1.1.0')
  const archive = join(releases.folder, 'download/v1.1.0/app.tar.zst')
  const sha256 = createHash('sha256').update(readFileSync(archive)).digest('hex')
  const half = join(root, `${sha256.slice(0, 12)}.download`)
  writeFileSync(half, readFileSync(archive).subarray(0, 50))
  rmSync(archive)
  await runner.check()
  expect(runner.update).toEqual({ status: 'failed' })
  expect(existsSync(half)).toBe(true)
})
