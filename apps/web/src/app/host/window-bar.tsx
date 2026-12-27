import { ChevronLeft, ChevronRight, Menu } from 'lucide-react'
import { type ReactNode, useEffect, useSyncExternalStore } from 'react'
import { isApple } from '@/app/hotkeys'
import { desktopApp } from '@/lib/desktop'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'

// What the shell adds in the desktop app, whose window has no title bar (M19 §6): nothing here
// shows in a browser. Where the system's window buttons are, and what the window is dragged by, is
// in `theme.css` (`data-app-window`).

/**
 * The top of the sidebar, as high as the content's top row beside it: the window's buttons on
 * macOS, elsewhere the button that opens the menus, and `children` at its end. Over the icon rail,
 * which is narrower than macOS's buttons, it looks like a part of that row; on macOS a line under
 * both closes the bar, and the rail starts below it.
 */
export function SidebarWindowBar({ children }: { children: ReactNode }) {
  const app = desktopApp()
  if (!app) return null
  return (
    <div
      data-window-bar
      className="flex h-(--window-bar) shrink-0 items-center justify-between px-2 group-data-[collapsible=icon]:w-[calc(100%+1px)] group-data-[collapsible=icon]:bg-background mac-window:group-data-[collapsible=icon]:border-b"
    >
      {isApple() ? (
        <span />
      ) : (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={m.desktop_menu()}
          onClick={(event) => {
            const { left, bottom } = event.currentTarget.getBoundingClientRect()
            void app.showMenu({ x: left, y: bottom + 4 })
          }}
        >
          <Menu />
        </Button>
      )}
      {children}
    </div>
  )
}

function onNavigate(listener: () => void) {
  window.navigation?.addEventListener('currententrychange', listener)
  return () => window.navigation?.removeEventListener('currententrychange', listener)
}

/** Whether there is a page to go back or forward to. */
export function useCanNavigate() {
  return {
    back: useSyncExternalStore(onNavigate, () => window.navigation?.canGoBack ?? false),
    forward: useSyncExternalStore(onNavigate, () => window.navigation?.canGoForward ?? false),
  }
}

/** Back and Forward, which a browser has beside the page's address. */
export function HistoryButtons() {
  const can = useCanNavigate()
  if (!desktopApp()) return null
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={m.desktop_menu_back()}
        disabled={!can.back}
        onClick={() => window.history.back()}
      >
        <ChevronLeft />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={m.desktop_menu_forward()}
        disabled={!can.forward}
        onClick={() => window.history.forward()}
      >
        <ChevronRight />
      </Button>
    </>
  )
}

/** The name of a window of its own, where the system lists the open windows. */
export function useWindowTitle(title: string) {
  useEffect(() => {
    document.title = title
  }, [title])
}
