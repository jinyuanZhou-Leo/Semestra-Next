/** The names of the calls between the pages and the app (`preload.ts`, `main/main.ts`). */

export const PAGE = {
  state: 'page:state',
  change: 'page:change',
  chooseBackupFolder: 'page:choose-backup-folder',
  resetBackupFolder: 'page:reset-backup-folder',
  openFolder: 'page:open-folder',
  check: 'page:check',
  restart: 'page:restart',
  localAi: 'page:local-ai',
  notify: 'page:notify',
  // From the app to the page.
  navigate: 'page:navigate',
} as const

export const START = {
  state: 'start:state',
  retry: 'start:retry',
  openLogs: 'start:open-logs',
  getInstaller: 'start:get-installer',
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
