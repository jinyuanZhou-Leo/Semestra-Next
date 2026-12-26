/** The names of the calls between the pages and the app (`preload.ts`, `main/main.ts`). */

export const PAGE = {
  state: 'page:state',
  change: 'page:change',
  chooseBackupFolder: 'page:choose-backup-folder',
  resetBackupFolder: 'page:reset-backup-folder',
  openFolder: 'page:open-folder',
  check: 'page:check',
  restart: 'page:restart',
  saved: 'page:saved',
  /** The page takes `navigate` now. */
  listening: 'page:listening',
  localAi: 'page:local-ai',
  setConnections: 'page:set-connections',
  notify: 'page:notify',
  setAppearance: 'page:set-appearance',
  setMenu: 'page:set-menu',
  showMenu: 'page:show-menu',
  setTray: 'page:set-tray',
  fitPanel: 'page:fit-panel',
  openWindow: 'page:open-window',
  openInMain: 'page:open-in-main',
  signIn: 'page:sign-in',
  cancelSignIn: 'page:cancel-sign-in',
  prepareDrag: 'page:prepare-drag',
  drag: 'page:drag',
  areCopies: 'page:are-copies',
  openFile: 'page:open-file',
  hasOpened: 'page:has-opened',
  takeOpened: 'page:take-opened',
  setProgress: 'page:set-progress',
  // From the app to the page.
  opened: 'page:opened',
  woke: 'page:woke',
  navigate: 'page:navigate',
  command: 'page:command',
  save: 'page:save',
} as const

/**
 * What `openFile` opens in another app: documents, pictures, sound and film. Nothing a system
 * would run (programs, scripts, web pages): the files of a course come from elsewhere.
 */
export const OPENS: readonly string[] = [
  ...['pdf', 'doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx', 'odt', 'odp', 'ods', 'rtf', 'epub'],
  ...['txt', 'md', 'csv', 'tsv', 'tex', 'bib', 'c', 'h', 'cpp', 'hpp', 'java', 'ipynb'],
  ...['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'tif', 'tiff', 'bmp'],
  ...['mp3', 'm4a', 'wav', 'mp4', 'm4v', 'mov', 'webm'],
]

export const START = {
  state: 'start:state',
  retry: 'start:retry',
  openLogs: 'start:open-logs',
  getInstaller: 'start:get-installer',
} as const

export const ABOUT = {
  state: 'about:state',
  check: 'about:check',
  restart: 'about:restart',
  getInstaller: 'about:get-installer',
  changelog: 'about:changelog',
} as const

export type StartFailure =
  | 'offline'
  | 'disk_full'
  | 'installer'
  | 'data_too_new'
  | 'upgrade_failed'
  | 'in_use'
  | 'start_failed'

/** What the start page shows: a step with an optional share done, or what went wrong. */
export interface StartState {
  title: string
  hint: string
  progress: number | null
  failed: boolean
  actions: { call: 'retry' | 'openLogs' | 'getInstaller'; label: string }[]
}

export interface StartBridge {
  state(): Promise<StartState>
  onState(listener: (state: StartState) => void): void
  call(action: 'retry' | 'openLogs' | 'getInstaller'): Promise<void>
}

export type AboutAction = 'check' | 'restart' | 'getInstaller'

/** What the About window shows below the name. */
export interface AboutState {
  title: string
  version: string
  /** What is known of a newer version. */
  update: string
  /** While it is downloaded, from 0 to 1. */
  progress: number | null
  action: { call: AboutAction; label: string; primary: boolean; enabled: boolean }
  changelog: string | null
}

export interface AboutBridge {
  state(): Promise<AboutState>
  onState(listener: (state: AboutState) => void): void
  call(action: AboutAction | 'changelog'): Promise<void>
}
