import type { DesktopBridge, DesktopState } from '@semestra/desktop-bridge'
import { vi } from 'vitest'
import { forgetDesktopState } from './state'

const initial: DesktopState = {
  platform: 'darwin',
  version: '2.20.0',
  shellVersion: '2.20.0',
  newShell: null,
  settings: { openAtLogin: false, keepRunning: true },
  update: { status: 'none' },
  rolledBack: null,
  localAi: { status: 'off', bytes: 140_000_000 },
  backups: { folder: '/Users/ada/备份', isDefault: true, last: null, failed: false },
}

/** For tests: the page runs in an app that does what it is asked and says so, like the real one. */
export function installApp(start: Partial<DesktopState> = {}) {
  let state = { ...initial, ...start }
  let hear: (state: DesktopState) => void = () => undefined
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
    onNavigate: () => () => undefined,
  } satisfies DesktopBridge
  window.semestraDesktop = bridge
  return { bridge, become }
}

export function removeApp() {
  delete window.semestraDesktop
  forgetDesktopState()
}
