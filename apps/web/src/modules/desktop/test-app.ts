import type { DesktopBridge, DesktopState } from '@semestra/desktop-bridge'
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
  backups: { folder: '/Users/ada/备份', isDefault: true, last: null, failed: false },
}

/** For tests: the page runs in an app that does what it is asked and says so, like the real one. */
export function installApp(start: Partial<DesktopState> = {}) {
  let state = { ...initial, ...start }
  let hear: (state: DesktopState) => void = () => undefined
  let command: (id: string) => void = () => undefined
  let navigate: (url: string) => void = () => undefined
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
  } satisfies DesktopBridge
  window.semestraDesktop = bridge
  /** Chooses a command in the menus. */
  const choose = (id: string) => command(id)
  /** Asks the page to go somewhere, as a notification or another window does. */
  const goTo = (url: string) => navigate(url)
  /** Has the page save, as before it goes. */
  const save = () => saves()
  return { bridge, become, choose, goTo, save }
}

export function removeApp() {
  delete window.semestraDesktop
  forgetDesktopState()
}
