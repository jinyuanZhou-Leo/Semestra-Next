import type { SettingsSearchRow } from '@/app/extensions'
import { m } from '@/paraglide/messages'
import { desktopState } from '../state'
import { trayIconDescription, trayIconLabel } from './tray-icon'

// The rows settings search finds in this module's sections (M11 §5.2); each is the `searchId` of
// the row with the same name in the section.

export const running: readonly SettingsSearchRow[] = [
  { id: 'open-at-login', label: m.desktop_open_at_login, keywords: ['startup', '自启动'] },
  {
    id: 'keep-running',
    label: m.desktop_keep_running,
    description: m.desktop_keep_running_description,
    keywords: ['background', '后台'],
  },
  {
    id: 'tray-icon',
    label: trayIconLabel,
    description: trayIconDescription,
    keywords: ['menu bar', 'tray', '菜单栏', '托盘'],
    // An app installed before there was a choice.
    available: async () => (await desktopState())?.settings.trayIcon !== undefined,
  },
]

export const update: readonly SettingsSearchRow[] = [
  { id: 'version', label: m.desktop_version, keywords: ['update', '更新', '升级'] },
]

export const backups: readonly SettingsSearchRow[] = [
  { id: 'folder', label: m.desktop_backups_folder },
  { id: 'data', label: m.desktop_data_folder },
]

export const localAi: readonly SettingsSearchRow[] = [
  { id: 'use', label: m.desktop_local_ai_use, description: m.desktop_local_ai_description },
]

const allowed = async () => (await desktopState())?.connections?.on === true

export const connections: readonly SettingsSearchRow[] = [
  {
    id: 'allow',
    label: m.desktop_connections_allow,
    description: m.desktop_connections_allow_description,
    keywords: ['serve', 'server', 'mcp', 'api', '服务器'],
  },
  {
    id: 'access',
    label: m.desktop_connections_access,
    options: [m.desktop_connections_access_computer, m.desktop_connections_access_network],
    keywords: ['lan', 'localhost', '局域网', '本机'],
    available: allowed,
  },
  { id: 'port', label: m.desktop_connections_port, available: allowed },
]
