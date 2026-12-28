/**
 * What the desktop app gives the page in its window (M19 §4): everything the web app can ask of
 * the computer it runs on goes through this one object, `window.semestraDesktop`. In a browser it
 * is not there.
 *
 * The page and the app are updated separately (M19 §5): the page often; the app less so, and
 * where it cannot replace itself only when the user installs it again. So a page meets older and
 * newer apps. Adding to this contract is fine as long as the page copes without the addition;
 * anything else (removing, changing what a call means) needs a new `BRIDGE_PROTOCOL`, and an
 * installed app then takes no more pages until it is the new one.
 */
export const BRIDGE_PROTOCOL = 1

/** The new version of Semestra, as far as this app got with it. */
export type UpdateState =
  | { status: 'none' }
  | { status: 'checking' }
  /** `progress` from 0 to 1. */
  | { status: 'downloading'; version: string; progress: number }
  /** Applied by `restart()`, or the next time the app starts. */
  | { status: 'ready'; version: string }
  /** It needs a newer app, which the user downloads and installs from `url`. */
  | { status: 'installer'; version: string; url: string }
  /** The last check or download did not work (it is tried again later). */
  | { status: 'failed' }

/** The libraries for local OCR and local embedding, a download of their own. */
export type LocalAiState =
  /** Not to be had for this kind of computer. */
  | { status: 'unavailable' }
  /** `bytes`: the download's size, once known. */
  | { status: 'off'; bytes: number | null }
  | { status: 'downloading'; progress: number }
  | { status: 'failed'; bytes: number | null }
  /** Downloaded; in use after a restart. */
  | { status: 'ready' }
  | { status: 'on' }

export interface DesktopSettings {
  openAtLogin: boolean
  /** Closing the window leaves Semestra running, so reminders and syncs go on. */
  keepRunning: boolean
  /** Its icon in macOS's menu bar, or the tray of Windows and Linux. An older app has no choice. */
  trayIcon?: boolean
}

/** Whether AI tools and scripts can connect to Semestra on this computer, and from where. */
export interface DesktopConnections {
  on: boolean
  /** Programs on this computer only, or those of other devices in its network as well. */
  access: 'computer' | 'network'
  /** Stays the same: it is part of the address each of them was given. */
  port: number
  /** They cannot connect although it is on: another program has the port. */
  portInUse: boolean
}

export interface DesktopState {
  platform: 'darwin' | 'win32' | 'linux'
  /** The version of Semestra running now. */
  version: string
  /** The version of the installed app itself. */
  shellVersion: string
  /**
   * A newer app to install by hand, where the app could not put it in its own place: nothing
   * depends on it, but it brings its own fixes.
   */
  newShell: { version: string; url: string } | null
  settings: DesktopSettings
  /**
   * What the icon opens (`DesktopTray`): a panel beside it, or the system's menu where the system
   * has no place for a panel (Linux). An older app shows nothing of the page there.
   */
  tray?: 'panel' | 'menu'
  update: UpdateState
  /** An update that did not start; the app went back to the version before it. */
  rolledBack: string | null
  localAi: LocalAiState
  /** An older app lets nothing connect. */
  connections?: DesktopConnections
  backups: {
    folder: string
    /** Whether that is where backups go unless the user picks another folder. */
    isDefault: boolean
    /** When the newest one was made (ISO 8601). */
    last: string | null
    /** The last one did not work, because its disk is not connected, say. */
    failed: boolean
  }
}

export interface DesktopNotification {
  title: string
  body: string
  /** A later one with the same tag replaces the earlier one. */
  tag: string
  /** The page a click opens, an address in the app. */
  url: string
  /** Only when the window is not in front of the user. */
  hiddenOnly: boolean
}

export type DesktopFolder = 'data' | 'backups' | 'logs'

/** One of the page's commands in the app's menus. */
export interface DesktopMenuItem {
  /** What `onCommand` hears when it is chosen. */
  id: string
  label: string
  /** In Electron's notation (`CmdOrCtrl+N`). A shortcut the page handles itself never gets here. */
  shortcut?: string
  /** The shortcut is only shown: typing it does something else where the page leaves it alone. */
  shortcutShownOnly?: boolean
  /** Not about the page in the main window, which stays where it is instead of coming forward. */
  elsewhere?: boolean
  enabled?: boolean
  /** A menu of its own instead of a command. */
  items?: DesktopMenuItem[]
}

/** The page's part of the menus, each in groups; the app adds what every app has (Copy, Quit). */
export interface DesktopMenu {
  file: DesktopMenuItem[][]
  view: DesktopMenuItem[][]
  go: DesktopMenuItem[][]
  help: DesktopMenuItem[][]
}

/** What the page shows at the app's icon in the menu bar or tray. */
export interface DesktopTray {
  /** The address, below `OWN_WINDOW`, of the page in the panel. */
  panel: string
  /** For the system's menu, in groups; the app adds its own (Open, Quit). */
  menu: DesktopTrayItem[][]
}

export interface DesktopTrayItem {
  label: string
  /** The page it opens in the main window; a line without one is only read. */
  url?: string
}

/** The user's choices the app's own parts follow: its menus, its windows, the window buttons. */
export interface DesktopAppearance {
  theme: 'system' | 'light' | 'dark'
  /** A BCP 47 tag, the language of the page. */
  locale: string
}

/** A page in a window of its own, beside the main one: the settings, a file. */
export interface DesktopWindow {
  /** Its address, below `OWN_WINDOW`. One window for each path: opened again, it goes there. */
  url: string
  /** How large it opens. */
  width: number
  height: number
  /** Opens again where the user left it, under this name. */
  name?: string
}

/** A file of Semestra to hand to the computer. */
export interface DesktopFile {
  /** Where Semestra serves it, an address in the app; the answer names it. */
  url: string
  /** The folders it is in, outermost first, when a folder is handed over with what is in it. */
  folders?: string[]
}

/** A file the user opened with Semestra: dropped on its icon, or chosen in "Open with". */
export interface DesktopOpenedFile {
  name: string
  /** Null when it could not be read. */
  data: Uint8Array | null
}

/** Between Semestra's files and those of the computer. What leaves Semestra is a copy. */
/** Copies to drag out. */
export interface DesktopCopies {
  /** What `drag` takes. */
  id: string
  /** The files it could not get, by their places in what was asked for. */
  missing: number[]
}

export interface DesktopFiles {
  /** Makes copies to drag out. Rejects when it can get none of the files. */
  prepareDrag(files: DesktopFile[]): Promise<DesktopCopies>
  /** Goes on with the drag under way as one of the system, with these copies; false without them. */
  drag(prepared: string): Promise<boolean>
  /** Whether files dropped on the page are the copies `drag` took out last. */
  areCopies(files: File[]): Promise<boolean>
  /** The extensions (`pdf`) of the files `open` takes: never one that runs something. */
  opens: readonly string[]
  /** Opens a copy, only to be read, in the system's app for it; false when there is none. */
  open(url: string): Promise<boolean>
  /** Whether there is something to take. */
  hasOpened(): Promise<boolean>
  /** What the user opened with Semestra since the last call. */
  takeOpened(): Promise<DesktopOpenedFile[]>
  /** Hears that there is something to take. */
  onOpened(listener: () => void): () => void
}

/** Where the addresses of the pages with a window of their own begin. */
export const OWN_WINDOW = '/window/'

/**
 * The page of a window made before it is asked for: Semestra without anything to see. The app
 * sends it to the page the window is then opened for (`onNavigate`).
 */
export const SPARE_WINDOW = '/window/spare'

/**
 * A sign-in on another site, in a window of its own that the page cannot see into: the page
 * never sees what is typed there, and the window starts with no sign-in and forgets it when it
 * closes.
 */
export type DesktopSignIn = {
  /** Where the window opens. */
  url: string
} & (
  | {
      /** Done when the window is about to go to an address beginning with this, never loaded. */
      redirect: string
    }
  | {
      /** Done when a GET of this path on the site of `url` answers 200: then `request` is made. */
      check: string
      /** Made once, as the signed-in user, on the site of `url`. */
      request: {
        path: string
        body: unknown
        /** Sent instead when the site answers 400 to `body`: a stricter one refused it. */
        fallback?: unknown
        /** A header that takes the (URL-encoded) value of a cookie, against forged requests. */
        csrf?: { cookie: string; header: string }
      }
    }
)

/** How a sign-in ended. */
export type DesktopSignInResult =
  /** The address it was done at (`redirect`). */
  | { url: string }
  /** What `request` answered; status 0 when it did not answer. */
  | { status: number; body: string }
  /** `url` could not be opened. */
  | { unreachable: true }
  /** The user is signed in, but on this other site (`check`): `url` should name that one. */
  | { movedTo: string }

export interface DesktopBridge {
  protocol: number
  state(): Promise<DesktopState>
  /** Hears every change of the state; returns how to stop. */
  onState(listener: (state: DesktopState) => void): () => void
  change(settings: Partial<DesktopSettings>): Promise<void>
  /** Asks for a folder and moves the backups there (new ones; existing ones stay). */
  chooseBackupFolder(): Promise<void>
  resetBackupFolder(): Promise<void>
  openFolder(folder: DesktopFolder): Promise<void>
  checkForUpdate(): Promise<void>
  /** Restarts Semestra, which applies what was downloaded; every page saves first (`onSave`). */
  restart(): Promise<void>
  /** What is left out stays as it is. Resolves once it applies. Newer apps only. */
  setConnections?(change: Partial<Omit<DesktopConnections, 'portInUse'>>): Promise<void>
  /** Downloads the local AI libraries, or removes them. */
  setLocalAi(on: boolean): Promise<void>
  /** False when the system refused to show it. */
  notify(notification: DesktopNotification): Promise<boolean>
  /** Null when the user closed the window first, or one is open already. Newer apps only. */
  signIn?(request: DesktopSignIn): Promise<DesktopSignInResult | null>
  /** Closes the window `signIn` opened for this page, which then answers null. */
  cancelSignIn?(): Promise<void>
  openWindow(window: DesktopWindow): Promise<void>
  /**
   * From a window of its own: the page to open in the main one, which comes forward. Without one
   * it stays where it is; only the panel (`setTray`) asks for that, so an app without it never sees
   * it.
   */
  openInMain(url?: string): Promise<void>
  /** A page to open: a clicked notification's, one from another window. */
  onNavigate(listener: (url: string) => void): () => void
  setAppearance(appearance: DesktopAppearance): Promise<void>
  /** The page's commands; null when it has none to offer. */
  setMenu(menu: DesktopMenu | null): Promise<void>
  /** Opens the menus as one, at a place in the page: on Windows and Linux they have no bar. */
  showMenu(at: { x: number; y: number }): Promise<void>
  /** What is at the icon; null when the page has nothing for it, and it opens the main window. */
  setTray?(tray: DesktopTray | null): Promise<void>
  /** From the page in the panel: how high it is, which the panel then is. */
  fitPanel?(height: number): Promise<void>
  /** A command chosen in the menus (`DesktopMenuItem.id`), or one of those below. */
  onCommand(listener: (id: string) => void): () => void
  /** Before the page goes (its window closes, the app restarts or quits): `save` what is not yet. */
  onSave(save: () => Promise<void>): void
  /** Not there in an app from before it was added. */
  files?: DesktopFiles
  /** The computer woke up, a moment ago: its network is on its way back. Newer than `files`. */
  onWake?(listener: () => void): () => void
  /** How far (0 to 1) the page's work is, for the app's icon; null when there is none. */
  setProgress?(share: number | null): Promise<void>
}

/** The commands of the app's own Settings item and of its About window. */
export const SETTINGS = 'settings'
export const CHANGELOG = 'changelog'

declare global {
  interface Window {
    semestraDesktop?: DesktopBridge
  }
}
