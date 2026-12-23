import { createWriteStream, mkdirSync, readdirSync, statSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { format } from 'node:util'
import type {
  DesktopFolder,
  DesktopNotification,
  DesktopSettings,
  DesktopState,
  LocalAiState,
  UpdateState,
} from '@semestra/desktop-bridge'
import {
  app,
  dialog,
  ipcMain,
  nativeTheme,
  net,
  protocol,
  shell,
  type BrowserWindow,
  type IpcMainInvokeEvent,
} from 'electron'
import { PAGE, START, type StartFailure, type StartState } from '../ipc.ts'
import { Backend, BackendFailed, type Channel, type Layout, type Step } from './backend.ts'
import { Components } from './components.ts'
import { forward, isOwnRequest, ORIGIN, withPolicy } from './forward.ts'
import { opensAtLogin, setOpensAtLogin, startedAtLogin } from './login-item.ts'
import { createTray, setMenu } from './menu.ts'
import { notify } from './notify.ts'
import { isNewer, type Release } from './release.ts'
import { SettingsFile } from './settings.ts'
import { stringsFor, type Strings } from './strings.ts'
import { NeedsInstaller, Updater } from './updater.ts'
import { createMainWindow, guard, isOwnPage, lockSession } from './windows.ts'

/**
 * Semestra as an app on this computer (M19). It opens a window, runs the server of Semestra as a
 * child process and carries the window's requests to it; it keeps Semestra up to date. It knows
 * nothing about courses, grades or anything else the server and the page are for.
 */

// Set by `build.mjs`.
declare const FEED: string
declare const PUBLIC_KEY: string
/** The repository, when the app runs from it (`pnpm dev`): its server and web build, no updates. */
declare const REPOSITORY: string | null

const APP_ID = 'cc.jyleo.semestra'
const START_PAGE = 'app://start/'
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000
/** A server that ends by itself is started again, but not over and over. */
const CRASHES = { most: 3, withinMs: 5 * 60 * 1000 }

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      codeCache: true,
    },
  },
])

function chooseUserData(): string {
  // On Windows the default roams between computers with the account; this can be gigabytes.
  const base = process.platform === 'win32' ? process.env.LOCALAPPDATA : undefined
  const folder =
    process.env.SEMESTRA_DESKTOP_DATA ??
    join(base ?? app.getPath('appData'), REPOSITORY ? 'Semestra Dev' : 'Semestra')
  mkdirSync(folder, { recursive: true })
  app.setPath('userData', folder)
  app.setPath('sessionData', join(folder, 'browser'))
  return folder
}

class Semestra {
  readonly #root: string
  readonly #data: string
  readonly #logs: string
  readonly #settings: SettingsFile
  readonly #components: Components
  readonly #strings: Strings = stringsFor(app.getPreferredSystemLanguages()[0] ?? '')
  readonly #updater: Updater
  #window: BrowserWindow | null = null

  #backend: Backend | null = null
  /** The running (or starting) server; requests from the window wait for it. */
  #channel = Promise.withResolvers<Channel>()
  #web: string | null = null
  /** Where in Semestra the window was, to come back there. */
  #page = `${ORIGIN}/`
  /** What the window was last told to show: what it does show changes only a moment later. */
  #shown = ''
  #running: { version: string; localAi: boolean } | null = null
  #crashes: number[] = []

  #start: StartState = this.#step('starting')
  #update: UpdateState = { status: 'none' }
  #localAi: LocalAiState | null = null // while downloading, or after it failed
  #quitting: 'no' | 'stopping' | 'now' = 'no'

  constructor(root: string) {
    this.#root = root
    this.#data = join(root, 'data')
    this.#logs = join(root, 'logs')
    this.#settings = new SettingsFile(join(root, 'settings.json'))
    this.#components = new Components(join(root, 'components'))
    this.#logToFile()
    const target = `${process.platform}-${process.arch}`
    const feed = { url: FEED, publicKey: PUBLIC_KEY }
    // Chromium's network, which follows the system's proxy settings.
    const fetch = (url: string, init?: RequestInit) => net.fetch(url, init)
    this.#updater = new Updater(feed, this.#components, fetch, target, (state) => {
      this.#update = state
      this.#announce()
    })
  }

  #logToFile(): void {
    mkdirSync(this.#logs, { recursive: true })
    const log = createWriteStream(join(this.#logs, 'app.log'), { flags: 'a' })
    console.error = (...values: unknown[]) =>
      log.write(`${new Date().toISOString()} ${format(...values)}\n`)
  }

  // --- the window ---------------------------------------------------------------------------

  open(): void {
    protocol.handle('app', (request) => this.#answer(request))
    lockSession()
    app.on('web-contents-created', (_event, contents) => guard(contents, this.#strings))
    setMenu(this.#strings, () => this.#navigate('?settings=account/desktop'))
    this.#listen()
    this.#window = createMainWindow(nativeTheme.shouldUseDarkColors)
    if (!startedAtLogin()) this.#window.once('ready-to-show', () => this.show())
    this.#window.on('close', (event) => {
      if (this.#quitting !== 'no') return
      event.preventDefault()
      if (this.#settings.values.keepRunning) this.#window?.hide()
      else app.quit()
    })
    createTray(this.#strings, () => this.show())
    void this.launch()
    if (!REPOSITORY) setInterval(() => void this.#check(), CHECK_EVERY_MS)
  }

  show(): void {
    if (!this.#window) return
    if (this.#window.isMinimized()) this.#window.restore()
    this.#window.show()
    this.#window.focus()
  }

  /** Opens a page in the window; `url` may be relative to the page there. */
  #navigate(url: string): void {
    this.show()
    this.#send(PAGE.navigate, url)
  }

  #send(channel: string, value: unknown): void {
    if (this.#window && !this.#window.isDestroyed()) this.#window.webContents.send(channel, value)
  }

  async #answer(request: Request): Promise<Response> {
    const { host, pathname } = new URL(request.url)
    if (host === 'start') {
      return (
        this.#file(join(import.meta.dirname, 'start'), pathname) ??
        new Response(null, { status: 404 })
      )
    }
    if (host !== 'semestra' || !isOwnRequest(request)) return new Response(null, { status: 403 })
    // The built web app comes straight from its folder, so the page shows while the server starts.
    const file = request.method === 'GET' && this.#web ? this.#file(this.#web, pathname) : null
    if (file) return file
    try {
      return await forward(request, await this.#channel.promise)
    } catch {
      return new Response(null, { status: 502 }) // the server is gone, or never came
    }
  }

  #file(folder: string, pathname: string): Promise<Response> | null {
    const path = resolve(
      folder,
      `.${pathname === '/' ? '/index.html' : decodeURIComponent(pathname)}`,
    )
    if (!path.startsWith(folder + sep)) return null
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) return null
    return net.fetch(pathToFileURL(path).href).then((response) => {
      const headers = new Headers(response.headers)
      headers.set(
        'cache-control',
        pathname.startsWith('/assets/') ? 'max-age=31536000, immutable' : 'no-cache',
      )
      if (path.endsWith('.html')) withPolicy(headers)
      return new Response(response.body, { headers })
    })
  }

  // --- starting -----------------------------------------------------------------------------

  #step(step: Step | 'downloading', progress: number | null = null): StartState {
    const s = this.#strings
    const first = step === 'downloading' || step === 'preparing'
    return {
      title: s[step],
      hint: step === 'starting' ? '' : first ? s.firstTimeHint : s.upgradingHint,
      progress,
      failed: false,
      actions: [],
    }
  }

  #failure(failure: StartFailure): StartState {
    const s = this.#strings
    const retry = { call: 'retry', label: s.retry } as const
    const logs = { call: 'openLogs', label: s.openLogs } as const
    const installer = { call: 'getInstaller', label: s.getInstaller } as const
    const actions = {
      offline: [retry],
      disk_full: [retry],
      installer: [installer],
      data_too_new: [installer],
      upgrade_failed: [retry, logs],
      start_failed: [retry, logs],
    }
    return {
      title: s[failure],
      hint: s[`${failure}Hint`],
      progress: null,
      failed: true,
      actions: actions[failure],
    }
  }

  /** Shows the start page with this on it. */
  #showStart(state: StartState): void {
    this.#start = state
    this.#send(START.state, state)
    if (this.#shown !== START_PAGE) void this.#load(START_PAGE)
  }

  async #load(url: string): Promise<void> {
    this.#shown = url
    // Rejects when another page is loaded meanwhile, which is then the one to show.
    await this.#window?.loadURL(url).catch(() => undefined)
  }

  /** Brings Semestra up: what was downloaded, or the first download, then its server. */
  async launch(): Promise<void> {
    this.#channel = Promise.withResolvers()
    this.#channel.promise.catch(() => undefined) // requests hear of it, if there are any
    try {
      if (REPOSITORY) {
        await this.#serve(repositoryLayout(REPOSITORY), 'dev')
        return
      }
      const { current, next } = this.#components
      if (next && this.#components.complete(next)) {
        try {
          return await this.#run(next)
        } catch (error) {
          // The data is as it was (`desktop.py`): the version before still reads it.
          if (!current || !this.#components.complete(current)) throw error
          console.error('going back to', current.version, error)
          this.#components.refuse(next.version)
          return await this.#run(current)
        }
      }
      await this.#run(current && this.#components.complete(current) ? current : await this.#fetch())
    } catch (error) {
      console.error('launch', error)
      this.#channel.reject(error)
      this.#showStart(this.#failure(failureOf(error)))
    }
  }

  async #fetch(): Promise<Release> {
    const report = (progress: number | null) => this.#showStart(this.#step('downloading', progress))
    report(null)
    return await this.#updater.first(this.#settings.values.localAi, report)
  }

  async #run(release: Release): Promise<void> {
    await this.#serve(this.#layoutOf(release), release.version)
    this.#components.started(release)
    await this.#components.clean(this.#settings.values.localAi)
    void this.#check()
  }

  #layoutOf(release: Release): Layout {
    const at = this.#components
    const code = at.directory('app', release.app)
    const localAi = this.#settings.values.localAi && at.has('localAi', release.localAi)
    return {
      runtime: at.directory('runtime', release.runtime),
      api: join(code, 'api'),
      web: join(code, 'web'),
      localAi: localAi ? at.directory('localAi', release.localAi!) : null,
    }
  }

  async #serve(layout: Layout, version: string): Promise<void> {
    // The page shows at once and waits for the server itself, unless there is more to wait for.
    // After a crash it is still there, with what the user was writing.
    const there = this.#web === layout.web && isOwnPage(this.#shown)
    this.#web = layout.web
    let page = there ? undefined : this.#load(this.#page)
    let waited = false
    const backend = await Backend.start(
      {
        layout,
        dataDir: this.#data,
        backupDir: this.#backupFolder(),
        logPath: join(this.#logs, 'server.log'),
      },
      (step) => {
        if (step !== 'starting') waited = true
        if (waited) this.#showStart(this.#step(step))
      },
    )
    this.#backend = backend
    this.#running = { version, localAi: layout.localAi !== null }
    this.#channel.resolve(backend.channel)
    void backend.ended.then(() => this.#ended(backend))
    if (waited) page = this.#load(this.#page)
    await page
  }

  /** The server ended. If nobody asked it to, it starts again; the page finds it by itself. */
  #ended(backend: Backend): void {
    if (this.#backend !== backend) return
    this.#backend = null
    console.error('the server ended by itself')
    const now = Date.now()
    this.#crashes = [...this.#crashes.filter((at) => now - at < CRASHES.withinMs), now]
    if (this.#crashes.length <= CRASHES.most) void this.launch()
    else this.#showStart(this.#failure('start_failed'))
  }

  async #stopServer(): Promise<void> {
    const backend = this.#backend
    this.#backend = null
    await backend?.stop()
  }

  async #restart(): Promise<void> {
    const url = this.#window?.webContents.getURL() ?? ''
    if (isOwnPage(url)) this.#page = url
    this.#web = null // load the page again: it may be another version
    this.#channel = Promise.withResolvers()
    this.#localAi = null
    await this.#stopServer()
    this.#update = { status: 'none' }
    await this.launch()
  }

  /** Stops the server before the app goes; `false` while that is still going on. */
  mayQuit(): boolean {
    if (this.#quitting === 'now') return true
    if (this.#quitting === 'no') {
      this.#quitting = 'stopping'
      this.#window?.hide()
      void this.#stopServer().finally(() => {
        this.#quitting = 'now'
        app.quit()
      })
    }
    return false
  }

  // --- what the page asks for ---------------------------------------------------------------

  #backupFolder(): string {
    return this.#settings.values.backupFolder ?? join(this.#root, 'backups')
  }

  #state(): DesktopState {
    const { keepRunning, backupFolder } = this.#settings.values
    const { shell: changed } = this.#updater
    const { refused } = this.#components
    return {
      platform: process.platform as DesktopState['platform'],
      version: this.#running?.version ?? '',
      shellVersion: app.getVersion(),
      newShell:
        changed && isNewer(changed, app.getVersion())
          ? { version: changed, url: `${FEED}/latest` }
          : null,
      settings: { openAtLogin: opensAtLogin(), keepRunning },
      update: this.#update,
      rolledBack:
        refused && this.#running && isNewer(refused, this.#running.version) ? refused : null,
      localAi: this.#localAiState(),
      backups: {
        folder: this.#backupFolder(),
        isDefault: backupFolder === null,
        last: newestBackup(this.#backupFolder()),
      },
    }
  }

  #localAiState(): LocalAiState {
    const pack = this.#components.current?.localAi
    if (!pack) return { status: 'unavailable' }
    if (this.#localAi) return this.#localAi
    if (this.#running?.localAi) return { status: 'on' }
    if (this.#settings.values.localAi && this.#components.has('localAi', pack)) {
      return { status: 'ready' }
    }
    return { status: 'off', bytes: pack.bytes }
  }

  #announce(): void {
    this.#send(PAGE.state, this.#state())
  }

  async #check(): Promise<void> {
    if (REPOSITORY || !this.#running) return
    await this.#updater.check(this.#settings.values.localAi, `${FEED}/latest`)
  }

  async #setLocalAi(on: boolean): Promise<void> {
    const release = this.#components.current
    if (!release?.localAi || this.#localAi?.status === 'downloading') return
    this.#settings.change({ localAi: on })
    if (!on) {
      if (this.#running?.localAi) await this.#restart() // in use; then `clean` deletes them
      else await this.#components.clean(false)
      return this.#announce()
    }
    const report = (progress: number) => {
      this.#localAi = { status: 'downloading', progress }
      this.#announce()
    }
    report(0)
    try {
      await this.#updater.download(release, true, report)
      this.#localAi = null
    } catch (error) {
      console.error('local AI', error)
      this.#settings.change({ localAi: false })
      this.#localAi = { status: 'failed', bytes: release.localAi.bytes }
    }
    this.#announce()
  }

  async #chooseBackupFolder(): Promise<void> {
    if (!this.#window) return
    const { filePaths } = await dialog.showOpenDialog(this.#window, {
      message: this.#strings.chooseBackupFolder,
      buttonLabel: this.#strings.choose,
      defaultPath: this.#backupFolder(),
      properties: ['openDirectory', 'createDirectory'],
    })
    if (filePaths[0]) this.#moveBackups(filePaths[0])
  }

  #moveBackups(folder: string | null): void {
    this.#settings.change({ backupFolder: folder })
    this.#backend?.moveBackups(this.#backupFolder())
    this.#announce()
  }

  async #openFolder(folder: DesktopFolder): Promise<void> {
    const path = { data: this.#data, backups: this.#backupFolder(), logs: this.#logs }[folder]
    mkdirSync(path, { recursive: true })
    await shell.openPath(path)
  }

  #change({ openAtLogin, keepRunning }: Partial<DesktopSettings>): void {
    if (typeof openAtLogin === 'boolean') setOpensAtLogin(openAtLogin)
    if (typeof keepRunning === 'boolean') this.#settings.change({ keepRunning })
    this.#announce()
  }

  #notify(message: DesktopNotification): Promise<boolean> {
    const inFront = this.#window?.isVisible() && this.#window.isFocused()
    if (message.hiddenOnly && inFront) return Promise.resolve(true)
    return notify(message, () => this.#navigate(message.url))
  }

  #listen(): void {
    // Only the page itself, in the main window, may call: never a frame in it or another window.
    const handle = (host: string, channel: string, act: (value: never) => unknown) =>
      ipcMain.handle(channel, (event: IpcMainInvokeEvent, value: unknown) => {
        const frame = event.senderFrame
        const url = frame && URL.parse(frame.url)
        const own = event.sender === this.#window?.webContents && frame === event.sender.mainFrame
        if (!own || url?.protocol !== 'app:' || url.host !== host) throw new Error('not allowed')
        return act(value as never)
      })
    const page = (channel: string, act: (value: never) => unknown) =>
      handle('semestra', channel, act)
    page(PAGE.state, () => this.#state())
    page(PAGE.change, (settings: Partial<DesktopSettings>) => this.#change(settings))
    page(PAGE.chooseBackupFolder, () => this.#chooseBackupFolder())
    page(PAGE.resetBackupFolder, () => this.#moveBackups(null))
    page(PAGE.openFolder, (folder: DesktopFolder) => this.#openFolder(folder))
    page(PAGE.check, () => this.#check())
    page(PAGE.restart, () => void this.#restart()) // its page goes before the answer would come
    page(PAGE.localAi, (on: boolean) => this.#setLocalAi(on))
    page(PAGE.notify, (message: DesktopNotification) => this.#notify(message))
    handle('start', START.state, () => this.#start)
    handle('start', START.retry, () => {
      this.#crashes = []
      this.#start = this.#step('starting')
      void this.launch()
    })
    handle('start', START.openLogs, () => this.#openFolder('logs'))
    handle('start', START.getInstaller, () => shell.openExternal(`${FEED}/latest`))
  }
}

function repositoryLayout(root: string): Layout {
  return {
    runtime: join(root, 'apps/api/.venv'),
    api: join(root, 'apps/api'),
    web: join(root, 'apps/web/dist'),
    localAi: null,
  }
}

function failureOf(error: unknown): StartFailure {
  if (error instanceof BackendFailed) return error.failure
  if (error instanceof NeedsInstaller) return 'installer'
  const code = (error as NodeJS.ErrnoException)?.code
  if (code === 'ENOSPC') return 'disk_full'
  if (code) return 'start_failed' // unpacking or the file system, not the network
  return 'offline'
}

function newestBackup(folder: string): string | null {
  try {
    const files = readdirSync(join(folder, 'db')).filter((name) => name.endsWith('.sqlite'))
    const newest = Math.max(...files.map((name) => statSync(join(folder, 'db', name)).mtimeMs))
    return Number.isFinite(newest) ? new Date(newest).toISOString() : null
  } catch {
    return null // nothing there yet, or the disk is not connected
  }
}

app.setName('Semestra')
app.setAppUserModelId(APP_ID)
const root = chooseUserData()
if (!app.requestSingleInstanceLock()) app.exit()

let semestra: Semestra | undefined
app.on('second-instance', () => semestra?.show())
app.on('activate', () => semestra?.show())
app.on('window-all-closed', () => app.quit())
app.on('before-quit', (event) => {
  if (semestra?.mayQuit() === false) event.preventDefault()
})
// Not `await`: Electron only gets ready once this module has run to its end.
void app.whenReady().then(() => {
  semestra = new Semestra(root)
  semestra.open()
})
