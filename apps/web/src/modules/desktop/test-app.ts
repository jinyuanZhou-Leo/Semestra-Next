import type { DesktopBridge, DesktopFiles, DesktopState } from '@semestra/desktop-bridge'
import { vi } from 'vitest'
import { forgetDesktopState } from './state'

const initial: DesktopState = {
  platform: 'darwin',
  version: '2.20.0',
  shellVersion: '2.20.0',
  newShell: null,
  settings: { openAtLogin: false, keepRunning: true, trayIcon: true },
  tray: 'panel',
  update: { status: 'none' },
  rolledBack: null,
  localAi: { status: 'off', bytes: 140_000_000 },
  connections: { on: false, access: 'computer', port: 16180, portInUse: false },
  backups: { folder: '/Users/ada/备份', isDefault: true, last: null, failed: false },
}

/** For tests: the page runs in an app that does what it is asked and says so, like the real one. */
export function installApp(start: Partial<DesktopState> = {}) {
  let state = { ...initial, ...start }
  let hear: (state: DesktopState) => void = () => undefined
  let command: (id: string) => void = () => undefined
  let navigate: (url: string) => void = () => undefined
  let opened: { name: string; data: Uint8Array | null }[] = []
  let hearOpened: () => void = () => undefined
  let wake: () => void = () => undefined
  let saves: () => Promise<void> = async () => undefined
  const become = (change: Partial<DesktopState>) => {
    state = { ...state, ...change }
    hear(state)
  }
  const bridge = {
    protocol: 1,
    state: async () => state,
    onState: (listener) => {
      hear = listener
      return () => undefined
    },
    change: vi.fn<DesktopBridge['change']>(async (settings) =>
      become({ settings: { ...state.settings, ...settings } }),
    ),
    chooseBackupFolder: vi.fn<DesktopBridge['chooseBackupFolder']>(async () => undefined),
    resetBackupFolder: vi.fn<DesktopBridge['resetBackupFolder']>(async () => undefined),
    openFolder: vi.fn<DesktopBridge['openFolder']>(async () => undefined),
    checkForUpdate: vi.fn<DesktopBridge['checkForUpdate']>(async () => undefined),
    restart: vi.fn<DesktopBridge['restart']>(async () => undefined),
    setConnections: vi.fn<NonNullable<DesktopBridge['setConnections']>>(async (change) =>
      become({ connections: { ...state.connections!, ...change } }),
    ),
    setLocalAi: vi.fn<DesktopBridge['setLocalAi']>(async () => undefined),
    notify: vi.fn<DesktopBridge['notify']>(async () => true),
    openWindow: vi.fn<DesktopBridge['openWindow']>(async () => undefined),
    openInMain: vi.fn<DesktopBridge['openInMain']>(async () => undefined),
    onNavigate: (listener) => {
      navigate = listener
      return () => undefined
    },
    setAppearance: vi.fn<DesktopBridge['setAppearance']>(async () => undefined),
    setMenu: vi.fn<DesktopBridge['setMenu']>(async () => undefined),
    showMenu: vi.fn<DesktopBridge['showMenu']>(async () => undefined),
    setTray: vi.fn<NonNullable<DesktopBridge['setTray']>>(async () => undefined),
    fitPanel: vi.fn<NonNullable<DesktopBridge['fitPanel']>>(async () => undefined),
    onCommand: (listener) => {
      command = listener
      return () => undefined
    },
    onSave: (listener) => {
      saves = listener
    },
    onWake: (listener) => {
      wake = listener
      return () => undefined
    },
    setProgress: vi.fn<NonNullable<DesktopBridge['setProgress']>>(async () => undefined),
    files: {
      prepareDrag: vi.fn<DesktopFiles['prepareDrag']>(async () => ({
        id: 'copies',
        missing: [],
      })),
      drag: vi.fn<DesktopFiles['drag']>(async () => true),
      areCopies: vi.fn<DesktopFiles['areCopies']>(async () => false),
      opens: ['pdf', 'docx'],
      open: vi.fn<DesktopFiles['open']>(async () => true),
      hasOpened: async () => opened.length > 0,
      takeOpened: async () => opened.splice(0),
      onOpened: (listener) => {
        hearOpened = listener
        return () => undefined
      },
    },
  } satisfies DesktopBridge
  window.semestraDesktop = bridge
  /** Chooses a command in the menus. */
  const choose = (id: string) => command(id)
  /** Asks the page to go somewhere, as a notification or another window does. */
  const goTo = (url: string) => navigate(url)
  /** Has the page save, as before it goes. */
  const save = () => saves()
  /** Opens files with the app; one without contents cannot be read. */
  const openFiles = (...files: (string | { name: string; data: null })[]) => {
    opened = files.map((file) =>
      typeof file === 'string' ? { name: file, data: new TextEncoder().encode(file) } : file,
    )
    hearOpened()
  }
  /** The computer wakes up. */
  const wakeUp = () => wake()
  return { bridge, become, choose, goTo, save, openFiles, wakeUp }
}

export function removeApp() {
  delete window.semestraDesktop
  forgetDesktopState()
}
