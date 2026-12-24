import { useRouter } from '@tanstack/react-router'
import { useEffect } from 'react'
import { preloadableNamed } from '@/app/extensions'
import { desktopApp } from '@/lib/desktop'

const DesktopMenu = preloadableNamed(() => import('./DesktopMenu'), 'DesktopMenu')

/**
 * Opens the pages the desktop app asks for without loading Semestra again: a clicked
 * notification's, or the settings from the app's menu, over the page that is open. And gives the
 * app the page's part of its menus.
 */
export function DesktopNavigation() {
  const router = useRouter()
  useEffect(
    () =>
      desktopApp()?.onNavigate((href) => {
        const url = new URL(href, window.location.href)
        if (url.origin !== window.location.origin) return
        void router.navigate({ href: url.pathname + url.search + url.hash })
      }),
    [router],
  )
  return desktopApp() ? <DesktopMenu /> : null
}
