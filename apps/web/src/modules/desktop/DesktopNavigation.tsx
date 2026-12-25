import { SPARE_WINDOW } from '@semestra/desktop-bridge'
import { type QueryClient, useQueryClient } from '@tanstack/react-query'
import { useLocation, useRouter } from '@tanstack/react-router'
import { useEffect } from 'react'
import { preloadableNamed } from '@/app/extensions'
import { SETTINGS_WINDOW, isSettingsAtAll } from '@/app/settings/use-settings-dialog'
import { reloadUiPrefs } from '@/app/ui-pref-reload'
import { atMost } from '@/lib/short-wait'
import { desktopApp, hasOwnWindow } from '@/lib/desktop'
import { leaveEditing } from '@/modules/tasks/components/editor-exit'
import { inDialog } from './in-dialog'

const DesktopMenu = preloadableNamed(() => import('./DesktopMenu'), 'DesktopMenu')
const save = (queryClient: QueryClient) => import('./save').then((s) => s.save(queryClient))

/** The address in the app that `href` names; undefined for anything else. */
function within(href: string): string | undefined {
  const url = URL.parse(href, window.location.href)
  if (url?.origin !== window.location.origin) return undefined
  return url.pathname + url.search + url.hash
}

/**
 * Opens the pages the desktop app asks for without loading Semestra again: a clicked
 * notification's, or one from another window. And gives the app the page's part of its menus. In a
 * window of its own a page stays the only one: every other page opens in the main window.
 */
export function DesktopNavigation() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const beside = useLocation({ select: (location) => hasOwnWindow(location.pathname) })
  useEffect(() => {
    const isAt = (page: string) => router.state.location.pathname === page
    return desktopApp()?.onNavigate((href) => {
      const to = within(href)
      // The app has brought this window forward. What is being filled in stays, and so does the
      // group on screen when only the settings were asked for.
      if (!to || inDialog() || (isAt(SETTINGS_WINDOW) && isSettingsAtAll(to))) return
      leaveEditing()
      const go = () => void router.navigate({ href: to, replace: beside })
      // Read when this window was made; the others have gone on since.
      if (isAt(SPARE_WINDOW)) void atMost(reloadUiPrefs(queryClient)).then(go)
      else go()
    })
  }, [router, queryClient, beside])
  useEffect(() => {
    const app = desktopApp()
    if (!app || !beside) return
    return router.history.block({
      enableBeforeUnload: false,
      blockerFn: ({ nextLocation }) => {
        if (hasOwnWindow(nextLocation.pathname)) return false
        void app.openInMain(nextLocation.href)
        return true
      },
    })
  }, [router, beside])
  useEffect(() => desktopApp()?.onSave(() => save(queryClient)), [queryClient])
  return desktopApp() && !beside ? <DesktopMenu /> : null
}
