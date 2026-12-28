import { createWriteStream, mkdirSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { format } from 'node:util'
import {
  CHANGELOG,
  SETTINGS,
  type DesktopAppearance,
  type DesktopConnections,
  type DesktopFile,
  type DesktopFolder,
  type DesktopMenu,
  type DesktopNotification,
  type DesktopSettings,
  type DesktopSignIn,
  type DesktopState,
  type DesktopTray,
  type DesktopWindow,
} from '@semestra/desktop-bridge'
import {
  app,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  powerMonitor,
  protocol,
  shell,
  BrowserWindow,
  type IpcMainInvokeEvent,
} from 'electron'
import { ABOUT, PAGE, START, type AboutState, type StartFailure, type StartState } from '../ipc.ts'
import { Backend, type Layout, type Step } from './backend.ts'
import { appImage } from './app-image.ts'
import { Components } from './components.ts'
import { Copies } from './copies.ts'
import { Feed } from './feed.ts'
import { forward, isOwnRequest, ORIGIN } from './forward.ts'
import { lastingArgs, opensAtLogin, setOpensAtLogin, startedAtLogin } from './login-item.ts'
import { setMenu } from './menu.ts'
import { notify } from './notify.ts'
import { filesIn, Opened } from './opened.ts'
import { beingReplaced, OwnUpdate } from './own-update.ts'
import { OwnWindows } from './own-windows.ts'
import { findPlace } from './place.ts'
import { Runner } from './runner.ts'
import { changeConnections, SettingsFile } from './settings.ts'
import { SignIn } from './sign-in.ts'
import { stringsFor, type Strings } from './strings.ts'
import { TrayIcon } from './tray.ts'
import { webFile } from './web-files.ts'
import {
  createAboutWindow,
  createMainWindow,
  followTheme,
  guard,
  hide,
  isOwnPage,
  lockSession,
  reloadAfterCrash,
  saved,
} from './windows.ts'

/**
 * Semestra as an app on this computer (M19): the window and what the page in it may ask of the
 * computer. `Runner` runs the server the window's requests go to and keeps it up to date. Nothing
 * here knows about courses, grades or anything else the server and the page are for.
 */

// Set by `build.mjs`.
/** Where releases are published; null for a packed development build. */
declare const FEED: string | null
declare const PUBLIC_KEY: string
/** The repository, when the app runs from it (`pnpm dev`): its server and web build, no updates. */
declare const REPOSITORY: string | null
/** A development build with its own release inside (`pack/installer.ts`): which one it is. */
declare const PACKED: string | null

/** Not a release: apart from the installed Semestra in everything the system sees. */
const DEVELOPMENT = REPOSITORY !== null || PACKED !== null
const NAME = DEVELOPMENT ? 'Semestra Dev' : 'Semestra'
const APP_ID = DEVELOPMENT ? 'cc.jyleo.semestra.dev' : 'cc.jyleo.semestra'
const START_PAGE = 'app://start/'
const ABOUT_PAGE = 'app://about/'
/** In the app's folder: new versions of the app itself. */
const OWN_UPDATE = 'app-update'
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000
/** A computer that wakes up takes a few seconds to be on its network again. */
const AWAKE_MS = 5000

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
  const folder = process.env.SEMESTRA_DESKTOP_DATA ?? join(base ?? app.getPath('appData'), NAME)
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
  readonly #feed: Feed
  readonly #runner: Runner
  readonly #ownUpdate: OwnUpdate
  /** `open` came to its end. */
  #isOpen = false
  readonly #copies: Copies
  readonly #opened = new Opened(() => this.#send(PAGE.opened, null))
  #strings: Strings
  #window: BrowserWindow | null = null
  #about: BrowserWindow | null = null
  readonly #own = new OwnWindows(
    (url) => {
      this.show()
      void this.#window?.loadURL(url).catch(() => undefined)
    },
    {
      get: (name) => this.#settings.values.windows[name],
      set: (name, place) =>
        this.#settings.change({ windows: { ...this.#settings.values.windows, [name]: place } }),
    },
  )
  readonly #tray = new TrayIcon({
    show: () => this.show(),
    openPage: (url) => this.#navigate(url),
  })
  readonly #signIn = new SignIn()
  /** How far the page's work is. */
  #work: number | null = null
  /** The page's commands in the menus, while it is there. */
  #menu: DesktopMenu | null = null

  /** The folder of the web app the window shows. */
  #web: string | null = null
  /** Where in Semestra the window was, to come back there. */
  #page = `${ORIGIN}/`
  /** What the window was last told to show: what it does show changes only a moment later. */
  #shown: 'start' | 'semestra' | null = null

  #start: StartState
  #quitting: 'no' | 'stopping' | 'now' = 'no'

  constructor(root: string) {
    this.#root = root
    this.#data = join(root, 'data')
    this.#logs = join(root, 'logs')
    this.#settings = new SettingsFile(join(root, 'settings.json'))
    this.#strings = this.#chosenStrings()
    this.#start = this.#step('starting')
    this.#logToFile()
    // Chromium's network, which follows the system's proxy settings.
    const fetch = (url: string, init?: RequestInit) =>
      // Without `Range` for the release inside: a file answers it with a part, called the whole.
      net.fetch(url, PACKED ? { signal: init?.signal ?? null } : init)
    const url = FEED ?? pathToFileURL(join(process.resourcesPath, 'release')).href
    this.#feed = new Feed(url, PUBLIC_KEY, fetch, `${process.platform}-${process.arch}`)
    this.#ownUpdate = newOwnUpdate(join(root, OWN_UPDATE))
    this.#copies = new Copies(join(root, 'copies'), async (url) =>
      forward(new Request(url), await this.#runner.channel),
    )
    const settings = this.#settings
    this.#runner = new Runner(
      new Components(join(root, 'components'), PACKED),
      this.#feed,
      {
        get localAi() {
          return settings.values.localAi
        },
        setLocalAi: (localAi) => settings.change({ localAi }),
        get connections() {
          const { on, access, port } = settings.values.connections
          return on ? { access, port } : null
        },
      },
      (layout, connections, listener, signal) =>
        Backend.start(
          {
            layout,
            dataDir: this.#data,
            backupDir: this.#backupFolder(),
            connections,
            logPath: join(this.#logs, 'server.log'),
          },
          listener,
          signal,
        ),
      {
        page: (web, anew) => this.#showPage(web, anew),
        progress: (step, share) => this.#showStep(step, share),
        failed: (failure) => this.#showStart(this.#failure(failure)),
        ready: () => {
          if (this.#shown === 'start') void this.#load('semestra')
        },
        changed: () => this.#announce(),
      },
      this.#ownUpdate,
      REPOSITORY ? repositoryLayout(REPOSITORY) : null,
    )
  }

  #logToFile(): void {
    mkdirSync(this.#logs, { recursive: true })
    const log = createWriteStream(join(this.#logs, 'app.log'), { flags: 'a' })
    console.error = (...values: unknown[]) =>
      log.write(`${new Date().toISOString()} ${format(...values)}\n`)
    // Electron still tells the user; this is for finding out why.
    process.on('uncaughtExceptionMonitor', (error) => console.error('uncaught', error))
  }

  /** The new version of the app takes over, once this one has quit; false when there is none. */
  replaceApp(still?: () => boolean): Promise<boolean> {
    return this.#ownUpdate.replace(join(this.#logs, 'app.log'), still)
  }

  // --- the window ---------------------------------------------------------------------------

  open(): void {
    protocol.handle('app', (request) => this.#answer(request))
    lockSession()
    // The sign-in window shows another site, with rules of its own (`sign-in.ts`).
    app.on('web-contents-created', (_event, contents) => {
      if (!this.#signIn.has(contents.session)) guard(contents, () => this.#strings)
    })
    this.#listen()
    nativeTheme.themeSource = this.#settings.values.theme
    nativeTheme.on('updated', () => {
      for (const window of [this.#window, this.#about, ...this.#own.all()])
        if (window) followTheme(window)
      this.#tray.followTheme()
    })
    // The menus say what the window in front can do.
    app.on('browser-window-created', (_event, window) => {
      window.on('enter-full-screen', () => this.#showMenu())
      window.on('leave-full-screen', () => this.#showMenu())
      window.on('focus', () => this.#showMenu())
    })
    this.#window = createMainWindow()
    this.#window.webContents.once('did-finish-load', () => this.#ownUpdate.up())
    // Its commands and work go with the page, whichever way it goes; the next one brings its own.
    this.#window.webContents.on('did-navigate', () => this.#forgetPage())
    this.#window.webContents.on('render-process-gone', (_event, { reason }) => {
      console.error('the page is gone:', reason)
      this.#forgetPage()
    })
    reloadAfterCrash(this.#window, () => {
      if (this.#quitting === 'no' && this.#shown) void this.#loadMain(this.#shown)
    })
    if (!startedAtLogin()) this.#window.once('ready-to-show', () => this.show())
    this.#window.on('close', (event) => {
      if (this.#quitting !== 'no') return
      event.preventDefault()
      if (!this.#settings.values.keepRunning) app.quit()
      else if (this.#window) hide(this.#window)
    })
    // A page that closes itself takes the window along, without asking above.
    this.#window.on('closed', () => {
      this.#window = null
      app.quit()
    })
    // The taskbar has a new button for it.
    this.#window.on('show', () => this.#showProgress())
    this.#window.on('show', () => this.#keepSpare())
    this.#window.on('hide', () => this.#keepSpare())
    let awake: NodeJS.Timeout | undefined
    powerMonitor.on('resume', () => {
      clearTimeout(awake)
      awake = setTimeout(() => this.#send(PAGE.woke, null), AWAKE_MS)
    })
    this.#showTray()
    this.#showMenu()
    void this.#runner.launch()
    setInterval(() => void this.#runner.check(), CHECK_EVERY_MS)
    this.#isOpen = true
  }

  show(): void {
    if (!this.#window) return
    if (this.#window.isMinimized()) this.#window.restore()
    this.#window.show()
    this.#window.focus()
  }

  /** The page takes them, once it is there. */
  openFiles(paths: readonly string[]): void {
    this.#opened.add(paths)
  }

  /** Opens a page in the main window. */
  #navigate(url: string): void {
    this.show()
    this.#send(PAGE.navigate, url)
  }

  #send(channel: string, value: unknown): void {
    this.#window?.webContents.send(channel, value)
  }

  #setMenu(menu: DesktopMenu | null): void {
    this.#menu = menu
    this.#showMenu()
    this.#keepSpare()
  }

  /** While the user has Semestra on screen, the next window is made before it is asked for. */
  #keepSpare(): void {
    const window = this.#window
    const open = window !== null && (window.isVisible() || window.isMinimized())
    this.#own.keepSpare(this.#menu !== null && open)
  }

  /** What the page gave the app's own parts goes with it. */
  #forgetPage(): void {
    this.#setMenu(null)
    this.#tray.setContent(null)
    this.#work = null
    this.#showProgress()
  }

  /** Shows the menus as they are to be now, and what else says the same. */
  #showMenu(): void {
    this.#about?.webContents.send(ABOUT.state, this.#aboutState())
    setMenu(
      this.#strings,
      this.#menu,
      {
        about: () => this.#showAbout(),
        checkForUpdate: () => {
          this.#showAbout()
          this.#checkForUpdate()
        },
        settings: () => this.#send(PAGE.command, SETTINGS),
        openLogs: () => void this.#openFolder('logs'),
        command: ({ id, elsewhere }) => {
          if (!elsewhere) this.show()
          this.#send(PAGE.command, id)
        },
      },
      {
        fullScreen: BrowserWindow.getFocusedWindow()?.isFullScreen() ?? false,
        development: DEVELOPMENT,
      },
    )
  }

  #showTray(): void {
    this.#tray.set({ shown: this.#settings.values.trayIcon, strings: this.#strings })
  }

  #chosenStrings(): Strings {
    return stringsFor(this.#settings.values.locale ?? app.getPreferredSystemLanguages()[0] ?? '')
  }

  #setAppearance({ theme, locale }: DesktopAppearance): void {
    if (theme !== 'light' && theme !== 'dark') theme = 'system'
    this.#settings.change({ theme, locale })
    nativeTheme.themeSource = theme
    this.#strings = this.#chosenStrings()
    this.#showTray()
    this.#showMenu()
  }

  async #answer(request: Request): Promise<Response> {
    const { host, pathname } = new URL(request.url)
    if (host === 'start' || host === 'about') {
      const file = await webFile(join(import.meta.dirname, host), pathname)
      return file ?? new Response(null, { status: 404 })
    }
    if (host !== 'semestra' || !isOwnRequest(request)) return new Response(null, { status: 403 })
    // The built web app comes straight from its folder, so the page shows while the server starts.
    const file = request.method === 'GET' && this.#web ? await webFile(this.#web, pathname) : null
    if (file) return file
    try {
      return await forward(request, await this.#runner.channel)
    } catch {
      return new Response(null, { status: 502 }) // the server is gone, or never came
    }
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
    const logs = { call: 'openLogs', label: s.showLogs } as const
    const installer = { call: 'getInstaller', label: s.getInstaller } as const
    const actions = {
      offline: [retry],
      disk_full: [retry],
      installer: [installer],
      data_too_new: [{ call: 'retry', label: s.getInstaller } as const],
      in_use: [retry],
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
    this.#about?.webContents.send(ABOUT.state, this.#aboutState())
    this.#showProgress()
    if (this.#shown !== 'start') void this.#load('start')
  }

  async #load(page: 'start' | 'semestra'): Promise<void> {
    if (this.#quitting !== 'no') return
    this.#shown = page
    if (page === 'semestra') this.#own.resume()
    // The user was in one of them: how starting goes shows in the main window.
    else if (this.#own.suspend()) this.show()
    await this.#loadMain(page)
  }

  async #loadMain(page: 'start' | 'semestra'): Promise<void> {
    const left = this.#window?.webContents.getURL() ?? ''
    if (isOwnPage(left)) this.#page = left
    // Rejects when another page is loaded meanwhile, which is then the one to show.
    const url = page === 'start' ? START_PAGE : this.#page
    await this.#window?.loadURL(url).catch(() => undefined)
  }

  /** The page shows at once and waits for the server itself, unless there is more to wait for. */
  #showPage(web: string, anew: boolean): void {
    this.#web = web
    // After a crash it is still there, with what the user was writing.
    if (anew || this.#shown !== 'semestra') void this.#load('semestra')
  }

  #showStep(step: Step | 'downloading', share: number | null): void {
    if (step === 'starting' && this.#shown !== 'start') return
    this.#showStart(this.#step(step, share))
  }

  /** Stops the server before the app goes; `false` while that is still going on. */
  mayQuit(): boolean {
    if (this.#quitting === 'now') return true
    if (this.#quitting === 'no') void this.#quit()
    return false
  }

  /** With `again` it starts anew, as the new version of the app that is ready. */
  async #quit(again = false): Promise<void> {
    this.#quitting = 'stopping'
    if (this.#isOpen) this.#ownUpdate.up()
    this.#window?.hide()
    this.#own.suspend()
    this.#tray.stop()
    try {
      await this.#saved()
      await this.#runner.close()
      if (again && !(await this.replaceApp())) relaunch()
    } finally {
      this.#quitting = 'now'
      // Without asking their pages: one that hangs never answers.
      for (const window of BrowserWindow.getAllWindows()) window.destroy()
      app.quit()
    }
  }

  // --- what the page asks for ---------------------------------------------------------------

  #backupFolder(): string {
    return this.#settings.values.backupFolder ?? join(this.#root, 'backups')
  }

  #state(): DesktopState {
    const { keepRunning, trayIcon, backupFolder, connections } = this.#settings.values
    const newShell = this.#ownUpdate.byHand
    return {
      platform: process.platform as DesktopState['platform'],
      version: this.#runner.version,
      shellVersion: app.getVersion(),
      newShell: newShell === null ? null : { version: newShell, url: this.#feed.installerUrl },
      settings: { openAtLogin: opensAtLogin(), keepRunning, trayIcon },
      tray: TrayIcon.kind,
      update: this.#runner.update,
      rolledBack: this.#runner.rolledBack,
      localAi: this.#runner.localAi,
      connections: { ...connections, portInUse: connections.on && this.#runner.portInUse },
      backups: {
        folder: this.#backupFolder(),
        isDefault: backupFolder === null,
        last: newestBackup(this.#backupFolder()),
        failed: this.#runner.backupFailed,
      },
    }
  }

  #announce(): void {
    this.#send(PAGE.state, this.#state())
    for (const { webContents } of this.#own.all()) webContents.send(PAGE.state, this.#state())
    this.#about?.webContents.send(ABOUT.state, this.#aboutState())
    this.#showProgress()
  }

  /**
   * On the app's icon in the Dock or the taskbar: what the user waits for, one bar for all of it.
   * An update is not among it, it comes by itself.
   */
  #showProgress(): void {
    const { localAi } = this.#runner
    const shares = [
      this.#shown === 'semestra' ? this.#work : this.#start.progress,
      localAi.status === 'downloading' ? localAi.progress : null,
    ].filter((share) => share !== null)
    const sum = shares.reduce((all, share) => all + share, 0)
    this.#window?.setProgressBar(shares.length > 0 ? sum / shares.length : -1)
  }

  // --- the About window ---------------------------------------------------------------------

  #showAbout(): void {
    if (this.#about) return this.#about.focus()
    const about = createAboutWindow(this.#strings.about)
    this.#about = about
    about.once('ready-to-show', () => about.show())
    about.on('closed', () => {
      this.#about = null
    })
    void about.loadURL(ABOUT_PAGE).catch(() => undefined)
  }

  #aboutState(): AboutState {
    const s = this.#strings
    const { update, version } = this.#runner
    const fill = (text: string, name: string) => text.replace('{version}', name)
    // Until Semestra runs there may be none here to call up to date: it says what the start page says.
    const start = this.#isStarting() ? this.#start : null
    const busy = start
      ? !start.failed
      : update.status === 'checking' || update.status === 'downloading'
    const action = {
      ready: { call: 'restart', label: s.restart } as const,
      installer: { call: 'getInstaller', label: s.download } as const,
    }[update.status as string]
    return {
      title: s.about,
      // The app itself has one, too; before Semestra runs it is all there is.
      version: fill(s.version, version || app.getVersion()),
      update:
        start?.title ??
        fill(s[`update_${update.status}`], 'version' in update ? update.version : ''),
      progress: start?.progress ?? (update.status === 'downloading' ? update.progress : null),
      action: {
        ...(action ?? { call: 'check', label: s.check }),
        primary: action !== undefined,
        enabled: !busy,
      },
      // In Semestra, once that is there.
      changelog: this.#menu && s.changelog,
    }
  }

  /** The start page shows, and nothing newer than what does not run yet is known. */
  #isStarting(): boolean {
    return this.#shown !== 'semestra' && this.#runner.update.status === 'none'
  }

  /** Unless there is one already. Without a Semestra that runs, starting it looks for one. */
  #checkForUpdate(): void {
    const { status } = this.#runner.update
    if (this.#isStarting()) {
      if (this.#start.failed) void this.#runner.launch()
    } else if (status === 'none' || status === 'failed') void this.#runner.check()
  }

  /** Every page saves what was changed last. */
  async #saved(): Promise<void> {
    // It has nothing to save, and while it loads it would not answer.
    this.#own.keepSpare(false)
    const windows = [this.#window, this.#tray.panel, ...this.#own.all()].filter(
      (window) => window !== null,
    )
    await Promise.all(windows.map(saved))
  }

  async #restart(): Promise<void> {
    this.#about?.close()
    if (this.#ownUpdate.ready) {
      if (this.#quitting === 'no') await this.#quit(true)
      return
    }
    await this.#saved()
    await this.#runner.restart()
  }

  async #chooseBackupFolder(window: BrowserWindow): Promise<void> {
    const { filePaths } = await dialog.showOpenDialog(window, {
      message: this.#strings.chooseBackupFolder,
      buttonLabel: this.#strings.choose,
      defaultPath: this.#backupFolder(),
      properties: ['openDirectory', 'createDirectory'],
    })
    if (filePaths[0]) this.#moveBackups(filePaths[0])
  }

  #moveBackups(folder: string | null): void {
    this.#settings.change({ backupFolder: folder })
    this.#runner.moveBackups(this.#backupFolder())
    this.#announce()
  }

  async #openFolder(folder: DesktopFolder): Promise<void> {
    const path = { data: this.#data, backups: this.#backupFolder(), logs: this.#logs }[folder]
    mkdirSync(path, { recursive: true })
    await shell.openPath(path)
  }

  #change({ openAtLogin, keepRunning, trayIcon }: Partial<DesktopSettings>): void {
    if (typeof openAtLogin === 'boolean') setOpensAtLogin(openAtLogin)
    if (typeof keepRunning === 'boolean') this.#settings.change({ keepRunning })
    if (typeof trayIcon === 'boolean') {
      this.#settings.change({ trayIcon })
      this.#showTray()
    }
    this.#announce()
  }

  async #setConnections(change: Partial<DesktopConnections>): Promise<void> {
    const connections = changeConnections(this.#settings.values.connections, change)
    this.#settings.change({ connections })
    this.#announce()
    await this.#runner.applyConnections()
  }

  #notify(message: DesktopNotification): Promise<boolean> {
    if (message.hiddenOnly && BrowserWindow.getFocusedWindow()) return Promise.resolve(true)
    return notify(message, () => this.#navigate(message.url))
  }

  /** Turns the drag under way in the window into one of the system. */
  async #drag(name: string, { webContents }: BrowserWindow): Promise<boolean> {
    const files = this.#copies.toDrag(name)
    if (!files[0]) return false
    const icon = await app.getFileIcon(files[0]).catch(() => null)
    webContents.startDrag({
      file: files[0],
      files,
      // macOS drags nothing without one.
      icon:
        icon && !icon.isEmpty()
          ? icon
          : nativeImage.createFromPath(join(import.meta.dirname, 'tray.png')),
    })
    return true
  }

  /** False when no app here opens it. */
  async #openFile(url: string): Promise<boolean> {
    const path = await this.#copies.toOpen(url)
    return path !== null && (await shell.openPath(path)) === ''
  }

  #listen(): void {
    type Act = (value: never, window: BrowserWindow) => unknown
    // Only the page itself, in a window made for it, may call: never a frame in it or a file.
    const handle = (host: string, channel: string, act: Act, own = false) =>
      ipcMain.handle(channel, (event: IpcMainInvokeEvent, value: unknown) => {
        const frame = event.senderFrame
        const url = frame && URL.parse(frame.url)
        const window = BrowserWindow.fromWebContents(event.sender)
        const known =
          window !== null &&
          (window === (host === 'about' ? this.#about : this.#window) ||
            (own && (this.#own.has(event.sender) || this.#tray.has(event.sender))))
        const top = frame === event.sender.mainFrame
        if (!known || !top || url?.protocol !== 'app:' || url.host !== host)
          throw new Error('not allowed')
        return act(value as never, window)
      })
    /** From every window of Semestra's pages. */
    const page = (channel: string, act: Act) => handle('semestra', channel, act, true)
    /** From the main one alone, whose page has the menus. */
    const main = (channel: string, act: Act) => handle('semestra', channel, act)
    page(PAGE.state, () => this.#state())
    page(PAGE.change, (settings: Partial<DesktopSettings>) => this.#change(settings))
    page(PAGE.chooseBackupFolder, (_value, window) => this.#chooseBackupFolder(window))
    page(PAGE.resetBackupFolder, () => this.#moveBackups(null))
    page(PAGE.openFolder, (folder: DesktopFolder) => this.#openFolder(folder))
    page(PAGE.check, () => this.#runner.check())
    // The page goes before an answer would come.
    page(PAGE.restart, () => void this.#restart())
    page(PAGE.setConnections, (change: Partial<DesktopConnections>) => this.#setConnections(change))
    page(PAGE.localAi, (on: boolean) => {
      // Without the libraries it may start again.
      void this.#saved().then(() => this.#runner.setLocalAi(on))
    })
    page(PAGE.notify, (message: DesktopNotification) => this.#notify(message))
    page(PAGE.openWindow, (window: DesktopWindow) => {
      this.#tray.hidePanel()
      this.#own.open(window)
    })
    page(PAGE.openInMain, (url: string | undefined) => {
      this.#tray.hidePanel()
      if (url === undefined) this.show()
      else this.#navigate(url)
    })
    page(PAGE.fitPanel, (height: number, window) => this.#tray.fit(window, height))
    page(PAGE.prepareDrag, (files: DesktopFile[]) => this.#copies.prepare(files))
    page(PAGE.drag, (name: string, window) => this.#drag(name, window))
    page(PAGE.areCopies, (paths: string[]) => this.#copies.wereDragged(paths))
    page(PAGE.openFile, (url: string) => this.#openFile(url))
    main(PAGE.hasOpened, () => this.#opened.any)
    main(PAGE.takeOpened, () => this.#opened.take())
    page(PAGE.signIn, (request: DesktopSignIn, window) => this.#signIn.run(request, window))
    page(PAGE.cancelSignIn, (_value, window) => this.#signIn.cancel(window))
    main(PAGE.setProgress, (share: number | null) => {
      this.#work = share
      this.#showProgress()
    })
    main(PAGE.setAppearance, (appearance: DesktopAppearance) => this.#setAppearance(appearance))
    main(PAGE.setMenu, (menu: DesktopMenu | null) => this.#setMenu(menu))
    main(PAGE.setTray, (tray: DesktopTray | null) => this.#tray.setContent(tray))
    main(PAGE.showMenu, ({ x, y }: { x: number; y: number }, window) => {
      const zoom = window.webContents.getZoomFactor()
      Menu.getApplicationMenu()?.popup({
        window,
        x: Math.round(x * zoom),
        y: Math.round(y * zoom),
      })
    })
    handle('about', ABOUT.state, () => this.#aboutState())
    handle('about', ABOUT.check, () => this.#checkForUpdate())
    handle('about', ABOUT.restart, () => void this.#restart())
    handle('about', ABOUT.getInstaller, () => shell.openExternal(this.#feed.installerUrl))
    handle('about', ABOUT.changelog, () => this.#send(PAGE.command, CHANGELOG))
    handle('start', START.state, () => this.#start)
    handle('start', START.retry, () => void this.#runner.launch())
    handle('start', START.openLogs, () => this.#openFolder('logs'))
    handle('start', START.getInstaller, () => shell.openExternal(this.#feed.installerUrl))
  }
}

function newOwnUpdate(folder: string): OwnUpdate {
  mkdirSync(folder, { recursive: true })
  const mac = process.platform === 'darwin'
  const place = findPlace({
    platform: process.platform,
    execPath: process.execPath,
    appImage: appImage(),
    args: lastingArgs(),
    folder,
    replace: mac ? join(process.resourcesPath, 'replace') : join(import.meta.dirname, 'replace.sh'),
  })
  return new OwnUpdate(folder, DEVELOPMENT ? null : place, app.getVersion())
}

function relaunch(): void {
  const file = appImage()
  app.relaunch(file ? { execPath: file, args: lastingArgs() } : undefined)
}

function repositoryLayout(root: string): Layout {
  return {
    runtime: join(root, 'apps/api/.venv'),
    api: join(root, 'apps/api'),
    web: join(root, 'apps/web/dist'),
    localAi: null,
  }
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

app.setName(NAME)
app.setAppUserModelId(APP_ID)
// The name of the installed `.desktop` file, by which Linux knows whose progress it is.
if (process.platform === 'linux')
  app.setDesktopName(DEVELOPMENT ? 'semestra-dev.desktop' : 'semestra.desktop')
const root = chooseUserData()
// Before it takes the lock, which the new version needs.
if (beingReplaced(join(root, OWN_UPDATE), app.getVersion())) app.exit()
/** Opened with Semestra before it is ready to take them. */
const early = filesIn(process.argv.slice(1), process.cwd())
if (!app.requestSingleInstanceLock({ files: early })) app.exit()

let semestra: Semestra | undefined
const openFiles = (paths: string[]) => {
  semestra?.show()
  if (semestra) semestra.openFiles(paths)
  else early.push(...paths)
}
app.on('second-instance', (_event, _args, _folder, given) =>
  openFiles((given as { files?: string[] } | null)?.files ?? []),
)
// How macOS says it, also when it starts the app for them.
app.on('open-file', (event, path) => {
  event.preventDefault()
  openFiles(filesIn([path], '/'))
})
app.on('activate', () => semestra?.show())
app.on('window-all-closed', () => app.quit())
app.on('before-quit', (event) => {
  if (semestra?.mayQuit() === false) event.preventDefault()
})
// Not `await`: Electron only gets ready once this module has run to its end.
void app.whenReady().then(async () => {
  try {
    const starting = new Semestra(root)
    // Not where it would get in the way: at login nobody asked for a window, and what the user
    // opens with Semestra would be lost. Until `semestra` is there, that is added to `early`.
    const free = () => early.length === 0 && !startedAtLogin()
    if (free() && (await starting.replaceApp(free))) return app.exit()
    semestra = starting
    semestra.open()
    semestra.openFiles(early)
  } catch (error) {
    // Without a window nobody could quit it, and the version before could not come back.
    console.error('cannot start', error)
    app.exit(1)
  }
})
