import type { DesktopAppearance, DesktopConnections } from '@semestra/desktop-bridge'
import type { Rectangle } from 'electron'
import { readJson, writeJson } from './files.ts'

/** What the user chose for the app on this computer, in `settings.json`. */
export interface Settings {
  keepRunning: boolean
  trayIcon: boolean
  localAi: boolean
  connections: Omit<DesktopConnections, 'portInUse'>
  /** null: the folder beside the data. */
  backupFolder: string | null
  /** As the page last had it, for what shows before the page; null: the computer's. */
  theme: DesktopAppearance['theme']
  locale: string | null
  /** Where the user left the windows with a name (`DesktopWindow.name`). */
  windows: Record<string, WindowPlace>
}

export interface WindowPlace {
  /** Not maximized. */
  bounds: Rectangle
  maximized: boolean
}

const DEFAULTS: Settings = {
  keepRunning: true,
  trayIcon: true,
  localAi: false,
  // A port few programs use; one that does can be made room for in the settings.
  connections: { on: false, access: 'computer', port: 16180 },
  backupFolder: null,
  theme: 'system',
  locale: null,
  windows: {},
}

/** `connections` with what `change` has that is one of its values: it comes from a page, or from a
 * file anyone can edit. */
export function changeConnections(
  connections: Settings['connections'],
  change: { [K in keyof Settings['connections']]?: unknown } | null | undefined,
): Settings['connections'] {
  const { on, access, port } = change ?? {}
  const isPort = typeof port === 'number' && Number.isInteger(port) && port >= 1024 && port <= 65535
  return {
    on: typeof on === 'boolean' ? on : connections.on,
    access: access === 'computer' || access === 'network' ? access : connections.access,
    port: isPort ? port : connections.port,
  }
}

export class SettingsFile {
  readonly #path: string
  #values: Settings

  constructor(path: string) {
    this.#path = path
    const saved = readJson(path) as Partial<Settings> | null
    const connections = changeConnections(DEFAULTS.connections, saved?.connections)
    this.#values = { ...DEFAULTS, ...saved, connections }
  }

  get values(): Readonly<Settings> {
    return this.#values
  }

  change(change: Partial<Settings>): void {
    this.#values = { ...this.#values, ...change }
    writeJson(this.#path, this.#values)
  }
}
