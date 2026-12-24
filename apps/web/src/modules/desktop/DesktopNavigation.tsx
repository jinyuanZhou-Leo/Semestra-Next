import { useLocation, useRouter } from '@tanstack/react-router'
import { useEffect } from 'react'
import { preloadableNamed } from '@/app/extensions'
import { desktopApp, hasOwnWindow } from '@/lib/desktop'
import { leaveEditing } from '@/modules/tasks/components/editor-exit'

const DesktopMenu = preloadableNamed(() => import('./DesktopMenu'), 'DesktopMenu')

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
  const beside = useLocation({ select: (location) => hasOwnWindow(location.pathname) })
  useEffect(
    () =>
      desktopApp()?.onNavigate((href) => {
        const to = within(href)
        if (!to) return
        leaveEditing()
        void router.navigate({ href: to, replace: beside })
      }),
    [router, beside],
  )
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
  return desktopApp() && !beside ? <DesktopMenu /> : null
}
