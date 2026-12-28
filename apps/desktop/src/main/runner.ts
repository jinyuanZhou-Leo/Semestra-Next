import type { LocalAiState, UpdateState } from '@semestra/desktop-bridge'
import { join } from 'node:path'
import type { StartFailure } from '../ipc.ts'
import {
  BackendFailed,
  type Backend,
  type Channel,
  type Connections,
  type Layout,
  type Listener,
  type Step,
} from './backend.ts'
import type { Components, Kind } from './components.ts'
import type { Feed } from './feed.ts'
import type { OwnUpdate } from './own-update.ts'
import { isNewer, type Offer, type Release } from './release.ts'

/**
 * Which version of Semestra runs (M19 §5): starts its server, moves to a new version or back to
 * the one before, brings a server that crashed back up, downloads updates, deletes what is no
 * longer used, and ends it all.
 *
 * Two rules keep these from getting in each other's way. What starts or stops the server happens
 * one after another (`#act`). Everything else, all that downloads or deletes, is one background
 * task (`#maintain`) that brings the disk in line with what the user chose; an action calls it
 * off and it begins again afterwards, going on where it was.
 */

/** What the window is told. */
export interface View {
  /** The page of the web app in `web` may show, loaded again when it is `anew`; its requests
   * wait for the server. */
  page(web: string, anew: boolean): void
  progress(step: Step | 'downloading', share: number | null): void
  failed(failure: StartFailure): void
  /** The server answers. */
  ready(): void
  /** Something in the state of the updates changed. */
  changed(): void
}

export interface Preferences {
  readonly localAi: boolean
  setLocalAi(on: boolean): void
  readonly connections: Connections
}

export type StartBackend = (
  layout: Layout,
  connections: Connections,
  listener: Listener,
  signal: AbortSignal,
) => Promise<Backend>

/** The version needs a newer app. */
class NeedsInstaller extends Error {}

/** A server that ends by itself is started again, but not over and over. */
const CRASHES = { most: 3, withinMs: 5 * 60 * 1000 }

/** Failures another version, or a fresh copy of this one, may not have. */
const OF_THE_VERSION = new Set<StartFailure>(['start_failed', 'upgrade_failed', 'data_too_new'])

interface Running {
  backend: Backend
  layout: Layout
  version: string
}

export class Runner {
  readonly #components: Components
  readonly #feed: Feed
  readonly #preferences: Preferences
  readonly #startBackend: StartBackend
  readonly #view: View
  readonly #repository: Layout | null
  readonly #own: OwnUpdate

  #running: Running | null = null
  /** Pending whenever there is no server. */
  #channel = pendingChannel()
  #crashes: number[] = []
  /** The release that was started last. */
  #tried: Release | null = null
  /** What did not come up, and why, for the next try. */
  #broken: { release: Release; failure: StartFailure } | null = null
  /** Whether a fresh copy of it was tried as well. */
  #replaced = false

  #action: Promise<void> = Promise.resolve()
  #acting = false
  readonly #closing = new AbortController()
  #upkeep: { done: Promise<void>; controller: AbortController } | null = null

  #update: UpdateState = { status: 'none' }
  #localAi: LocalAiState | null = null // while downloading, or after it failed
  #backupFailed = false
  #portInUse = false
  constructor(
    components: Components,
    feed: Feed,
    preferences: Preferences,
    startBackend: StartBackend,
    view: View,
    /** New versions of the app itself; what is ready takes over when the app starts again. */
    own: OwnUpdate,
    /** In development: the code to run, instead of releases. */
    repository: Layout | null = null,
  ) {
    this.#components = components
    this.#feed = feed
    this.#preferences = preferences
    this.#startBackend = startBackend
    this.#view = view
    this.#own = own
    this.#repository = repository
  }

  // --- what there is to know ------------------------------------------------------------------

  /** The running server, or the one on its way; rejects when that did not come up. */
  get channel(): Promise<Channel> {
    return this.#channel.promise
  }

  get version(): string {
    return this.#running?.version ?? ''
  }

  get update(): UpdateState {
    return this.#update
  }

  /** The last backup did not work. */
  get backupFailed(): boolean {
    return this.#backupFailed
  }

  /** Other programs may connect but cannot: another one has the port. */
  get portInUse(): boolean {
    return this.#portInUse
  }

  /** A newer version that did not start here. */
  get rolledBack(): string | null {
    const { refused } = this.#components
    return refused && this.#running && isNewer(refused, this.version) ? refused : null
  }

  get localAi(): LocalAiState {
    const pack = this.#components.current?.localAi
    if (!pack) return { status: 'unavailable' }
    if (this.#localAi) return this.#localAi
    if (this.#running?.layout.localAi) return { status: 'on' }
    const ready = this.#preferences.localAi && this.#components.has('localAi', pack)
    return ready ? { status: 'ready' } : { status: 'off', bytes: pack.bytes }
  }

  // --- what can be asked for ------------------------------------------------------------------

  /** Starts Semestra: the newest version here, or the first download. Also to try again. */
  launch(): Promise<void> {
    this.#crashes = []
    return this.#act(() => this.#launch())
  }

  /** Starts Semestra again, which applies what was downloaded. */
  restart(): Promise<void> {
    return this.#act(async () => {
      await this.#stop()
      await this.#launch()
    })
  }

  /**
   * Looks for a new version now. When the background task has looked already and is still deleting
   * old versions (on Windows that takes many seconds), it looks again after that.
   */
  async check(): Promise<void> {
    const { status } = this.#update
    if (this.#upkeep && (status === 'none' || status === 'failed')) {
      this.#update = { status: 'checking' }
      this.#view.changed()
      await this.#upkeep.done
    }
    this.#keepUp()
    await this.#upkeep?.done
  }

  async setLocalAi(on: boolean): Promise<void> {
    this.#preferences.setLocalAi(on)
    this.#localAi = null
    this.#view.changed()
    // Libraries in use cannot go; without them it starts anew.
    if (!on && this.#running?.layout.localAi) return await this.restart()
    this.#upkeep?.controller.abort()
    await this.#upkeep?.done
    this.#keepUp()
  }

  moveBackups(folder: string): void {
    this.#backupFailed = false
    this.#running?.backend.moveBackups(folder)
  }

  /** Applies what the user chose for other programs (`Preferences.connections`). */
  async applyConnections(): Promise<void> {
    // One that is on its way may have started with what was chosen before.
    await this.channel.catch(() => undefined)
    await this.#running?.backend.setConnections(this.#preferences.connections)
  }

  /** Ends everything; resolves once the server is gone. */
  async close(): Promise<void> {
    this.#closing.abort()
    this.#upkeep?.controller.abort()
    await this.#action
    await this.#upkeep?.done
    await this.#stop()
  }

  // --- starting and stopping ------------------------------------------------------------------

  /** One at a time. Asked for while another goes on (a second click), it is that one. */
  #act(action: () => Promise<void>): Promise<void> {
    if (this.#acting || this.#closing.signal.aborted) return this.#action
    this.#acting = true
    this.#action = (async () => {
      this.#upkeep?.controller.abort()
      await this.#upkeep?.done
      try {
        await action()
        this.#broken = null
        this.#replaced = false
      } catch (error) {
        if (!this.#closing.signal.aborted) this.#failed(error)
      }
      this.#acting = false
      if (this.#running) this.#keepUp()
    })()
    return this.#action
  }

  #failed(error: unknown): void {
    console.error('launch', error)
    const failure = failureOf(error)
    const release = this.#tried ?? this.#components.current
    this.#broken = release && OF_THE_VERSION.has(failure) ? { release, failure } : null
    this.#channel.reject(error)
    this.#channel = pendingChannel()
    this.#view.failed(failure)
  }

  async #launch(): Promise<void> {
    if (this.#running) return
    if (this.#repository) return await this.#start(this.#repository, 'dev', true)
    this.#tried = null
    await this.#mend()
    const { next } = this.#components
    if (next && this.#components.complete(next)) {
      try {
        return await this.#run(next)
      } catch (error) {
        const { current } = this.#components
        const back = current && current.version !== next.version
        // Another reason, a full disk say, would stop any version.
        if (!back || !OF_THE_VERSION.has(failureOf(error))) throw error
        // The data is as it was (`desktop.py`): the version before still reads it.
        console.error('going back to', current.version, error)
        this.#save(() => this.#components.refuse(next.version))
      }
    }
    const release = this.#components.current ?? (await this.#newest())
    // Something here may have been deleted, by a virus scanner say.
    if (!this.#components.complete(release)) await this.#download(release)
    await this.#run(release)
  }

  async #newest(): Promise<Release> {
    this.#view.progress('downloading', null)
    const { version, release } = await this.#feed.latest(this.#closing.signal)
    if (!release) throw new NeedsInstaller(version)
    return release
  }

  async #download(release: Release, again = false): Promise<void> {
    const report = (share: number) => this.#view.progress('downloading', share)
    report(0)
    const options = { signal: this.#closing.signal, again }
    await this.#feed.install(release, ['app', 'runtime'], this.#components, report, options)
  }

  /**
   * Before another try with a version that did not come up: a newer one may, and otherwise a
   * fresh copy of the same. Without a connection the try goes on with what is here.
   */
  async #mend(): Promise<void> {
    if (!this.#broken) return
    const { release: broken, failure } = this.#broken
    try {
      const release = await this.#newest()
      const { refused } = this.#components
      if (isNewer(release.version, broken.version) && release.version !== refused) {
        await this.#download(release)
        this.#save(() => this.#components.planNext(release))
      } else if (failure !== 'data_too_new' && !this.#replaced) {
        await this.#download(broken, true)
        this.#replaced = true
      }
    } catch (error) {
      if (error instanceof NeedsInstaller || this.#closing.signal.aborted) throw error
      console.error('nothing to mend it with', error)
    }
  }

  async #run(release: Release): Promise<void> {
    const at = this.#components
    const code = at.directory('app', release.app)
    const localAi = this.#preferences.localAi && at.has('localAi', release.localAi)
    this.#tried = release
    const layout = {
      runtime: at.directory('runtime', release.runtime),
      api: join(code, 'api'),
      web: join(code, 'web'),
      localAi: localAi ? at.directory('localAi', release.localAi!) : null,
    }
    await this.#start(layout, release.version, true)
    this.#save(() => at.started(release))
  }

  /** Notes something for the next time. Without the note (a full disk, say) this time goes on. */
  #save(write: () => void): void {
    try {
      write()
    } catch (error) {
      console.error('state', error)
    }
  }

  async #start(layout: Layout, version: string, anew: boolean): Promise<void> {
    this.#view.page(layout.web, anew)
    this.#portInUse = false
    const backend = await this.#startBackend(
      layout,
      this.#preferences.connections,
      {
        onStep: (step) => this.#view.progress(step, null),
        onBackup: (worked) => {
          this.#backupFailed = !worked
          this.#view.changed()
        },
        onConnections: (answer) => {
          this.#portInUse = answer === 'port_in_use'
          this.#view.changed()
        },
      },
      this.#closing.signal,
    )
    this.#running = { backend, layout, version }
    this.#channel.resolve(backend.channel)
    this.#view.ready()
    void backend.ended.then(() => this.#ended(backend))
  }

  /** The server ended. If nobody asked it to, the same version starts again. */
  #ended(backend: Backend): void {
    if (this.#running?.backend !== backend) return
    const { layout, version } = this.#running
    this.#running = null
    this.#channel = pendingChannel()
    console.error('the server ended by itself')
    const now = Date.now()
    this.#crashes = [...this.#crashes.filter((at) => now - at < CRASHES.withinMs), now]
    const tooOften = this.#crashes.length > CRASHES.most
    // After what is going on, which may be the end of its own start.
    void this.#action.then(() =>
      this.#act(async () => {
        if (this.#running) return
        if (tooOften) throw new BackendFailed('start_failed')
        // Not a new version: the page keeps what was being written.
        await this.#start(layout, version, false)
      }),
    )
  }

  async #stop(): Promise<void> {
    const running = this.#running
    if (!running) return
    this.#running = null
    this.#channel = pendingChannel()
    await running.backend.stop()
  }

  // --- the background -------------------------------------------------------------------------

  /** Sees to it that `#maintain` runs, unless it does. */
  #keepUp(): void {
    if (this.#upkeep || this.#acting || this.#closing.signal.aborted) return
    const { current } = this.#components
    if (!current || this.#repository) return
    const controller = new AbortController()
    const done = this.#maintain(current, controller.signal)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) console.error('upkeep', error)
      })
      .then(() => {
        this.#upkeep = null
      })
    this.#upkeep = { done, controller }
  }

  async #maintain(current: Release, signal: AbortSignal): Promise<void> {
    if (this.#preferences.localAi) await this.#fetchLocalAi(current, signal)
    const worked = await this.#fetchUpdate(current, signal)
    // What a download left half done, the next try goes on with.
    if (!worked || signal.aborted) return
    const inUse = this.#running?.layout.localAi != null
    await this.#components.clean(this.#preferences.localAi || inUse)
    await this.#own.clean()
  }

  async #fetchLocalAi(release: Release, signal: AbortSignal): Promise<void> {
    if (!release.localAi || this.#components.has('localAi', release.localAi)) return
    const say = (state: LocalAiState | null) => {
      this.#localAi = state
      this.#view.changed()
    }
    const report = (progress: number) => say({ status: 'downloading', progress })
    report(0)
    try {
      await this.#feed.install(release, ['localAi'], this.#components, report, { signal })
      say(null)
    } catch (error) {
      if (signal.aborted) {
        say(null)
        throw error
      }
      console.error('local AI', error)
      say({ status: 'failed', bytes: release.localAi.bytes })
      this.#save(() => this.#preferences.setLocalAi(false))
    }
  }

  /** Goes on with the app itself, of which a check before got only a part. */
  async #finishOwn(signal: AbortSignal): Promise<void> {
    try {
      const offer = await this.#feed.latest(signal)
      if (this.#own.wants(offer)) {
        await this.#own.fetch(offer, this.#feed, () => undefined, signal)
        this.#view.changed()
      }
    } catch (error) {
      if (signal.aborted) throw error
      console.error('the app itself', error)
    }
  }

  async #fetchUpdate(current: Release, signal: AbortSignal): Promise<boolean> {
    const say = (state: UpdateState) => {
      this.#update = state
      this.#view.changed()
    }
    say({ status: 'checking' })
    try {
      const components = this.#components
      // Something of it may have been deleted meanwhile; then there may be a newer one, too.
      if (components.next && !components.complete(components.next)) components.planNext(null)
      let { next } = components
      let offer: Offer | null = null
      if (!next) {
        offer = await this.#feed.latest(signal)
        const { version, release } = offer
        const wanted = isNewer(version, current.version) && version !== components.refused
        if (wanted) next = release
        const ownToo = this.#own.wants(offer)
        if (wanted && !release && !ownToo && !this.#own.ready) {
          say({ status: 'installer', version, url: this.#feed.installerUrl })
          return true
        }
        if (!ownToo) offer = null
      } else if (this.#own.unfinished) {
        // What there is stays ready meanwhile, and without a connection as well.
        say({ status: 'ready', version: next.version })
        await this.#finishOwn(signal)
        return true
      }
      const version = offer?.version ?? next?.version ?? this.#own.ready
      if (!version) {
        say({ status: 'none' })
        return true
      }
      // Of what there is to download, the app itself is the second half.
      const half = next && offer ? 0.5 : 1
      const report = (progress: number) => say({ status: 'downloading', version, progress })
      if (next) {
        const kinds: Kind[] = ['app', 'runtime']
        if (this.#preferences.localAi) kinds.push('localAi')
        const part = (share: number) => report(share * half)
        await this.#feed.install(next, kinds, components, part, { signal })
        components.planNext(next)
      }
      if (offer) {
        try {
          const part = (share: number) => report(1 - half + share * half)
          await this.#own.fetch(offer, this.#feed, part, signal)
        } catch (error) {
          // The rest of the version does without it.
          if (signal.aborted || !next) throw error
          console.error('the app itself', error)
        }
        if (!next && !this.#own.ready) {
          const needed = !offer.release && isNewer(version, current.version)
          say(
            needed
              ? { status: 'installer', version, url: this.#feed.installerUrl }
              : { status: 'none' },
          )
          return true
        }
      }
      say({ status: 'ready', version })
      return true
    } catch (error) {
      if (signal.aborted) {
        say({ status: 'none' })
        throw error
      }
      console.error('update', error)
      say({ status: 'failed' })
      return false
    }
  }
}

function pendingChannel(): PromiseWithResolvers<Channel> {
  const channel = Promise.withResolvers<Channel>()
  channel.promise.catch(() => undefined) // requests hear of it, if there are any
  return channel
}

function failureOf(error: unknown): StartFailure {
  if (error instanceof BackendFailed) return error.failure
  if (error instanceof NeedsInstaller) return 'installer'
  const code = (error as NodeJS.ErrnoException)?.code
  if (code === 'ENOSPC') return 'disk_full'
  if (code) return 'start_failed' // unpacking or the file system, not the network
  return 'offline'
}
