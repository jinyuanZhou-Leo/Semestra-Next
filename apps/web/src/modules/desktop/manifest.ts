import {
  Cable,
  Monitor,
  DatabaseBackup,
  Laptop,
  MonitorCog,
  RefreshCw,
  ScanText,
} from 'lucide-react'
import { defineModule, preloadable } from '@/app/extensions'
import { desktopApp } from '@/lib/desktop'
import { FILE_ITEM_ACTIONS, type FileItemAction } from '@/modules/files/types'
import { m } from '@/paraglide/messages'
import { DesktopNavigation } from './DesktopNavigation'
import { opensElsewhere, openElsewhere } from './open-file'
import { loadDesktopState } from './state'

const sections = () => import('./settings/sections')
/** The rows settings search finds in the sections, loaded when the search box is focused. */
const searchRows = () => import('./settings/search')

const shown = () => desktopApp() !== undefined
const prefetch = () => loadDesktopState()

/**
 * M19 桌面版: what the web app shows of the computer it runs on, inside the desktop app only. In
 * a browser nothing here appears.
 */
export default defineModule({
  id: 'desktop',
  kind: 'core',
  name: m.desktop_name,
  description: m.desktop_description,
  icon: Laptop,
  settingsSections: [
    {
      id: 'desktop-app',
      level: 'account',
      group: 'desktop',
      title: m.desktop_running_title,
      icon: MonitorCog,
      order: 10,
      shown,
      component: preloadable(() => sections().then((s) => ({ default: s.RunningSection }))),
      search: () => searchRows().then((s) => s.running),
      prefetch,
    },
    {
      id: 'desktop-update',
      level: 'account',
      group: 'desktop',
      title: m.desktop_update_title,
      icon: RefreshCw,
      order: 20,
      shown,
      component: preloadable(() => sections().then((s) => ({ default: s.UpdateSection }))),
      search: () => searchRows().then((s) => s.update),
      prefetch,
    },
    {
      id: 'desktop-backups',
      level: 'account',
      group: 'data',
      title: m.desktop_backups_title,
      description: m.desktop_backups_description,
      icon: DatabaseBackup,
      // Before exporting by hand.
      order: 8,
      shown,
      component: preloadable(() => sections().then((s) => ({ default: s.BackupsSection }))),
      search: () => searchRows().then((s) => s.backups),
      prefetch,
    },
    {
      id: 'desktop-connections',
      level: 'account',
      group: 'api-mcp',
      title: m.desktop_connections_title,
      icon: Cable,
      // Before the connections themselves, which are there once this is on.
      order: 5,
      // An app from before this could be allowed has nothing to show here.
      shown: () => desktopApp()?.setConnections !== undefined,
      component: preloadable(() =>
        import('./settings/ConnectionsSection').then((s) => ({ default: s.ConnectionsSection })),
      ),
      search: () => searchRows().then((s) => s.connections),
      prefetch,
    },
    {
      id: 'desktop-local-ai',
      level: 'account',
      group: 'ai-models',
      title: m.desktop_local_ai_title,
      icon: ScanText,
      order: 40,
      shown,
      component: preloadable(() =>
        import('./settings/LocalAiSection').then((s) => ({ default: s.LocalAiSection })),
      ),
      search: () => searchRows().then((s) => s.localAi),
      prefetch,
    },
  ],
  statusItems: [
    {
      id: 'desktop.update',
      order: 80,
      load: () => import('./status-line').then((line) => line.useUpdateLine),
    },
  ],
  overlays: [DesktopNavigation],
  extensions: {
    [FILE_ITEM_ACTIONS]: [
      {
        id: 'desktop.open',
        Label: () => m.desktop_open_default(),
        icon: Monitor,
        accepts: opensElsewhere,
        run: ({ item }) => openElsewhere(item),
      },
    ] satisfies FileItemAction[],
  },
})
