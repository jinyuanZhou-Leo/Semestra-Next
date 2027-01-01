import { useLocation } from '@tanstack/react-router'
import { type CSSProperties, Fragment, type ReactNode, useEffect, useRef, useState } from 'react'
import { readCollapsedMirror, writeCollapsedMirror } from '@/app/boot'
import { ShellToolbarSlot } from '@/app/host/ShellToolbar'
import { HistoryButtons } from '@/app/host/window-bar'
import { usePreferences } from '@/app/preferences'
import { useModules, usePages } from '@/app/registry'
import { useUiPref } from '@/app/ui-pref'
import { desktopApp } from '@/lib/desktop'
import { cn } from '@/lib/utils'
import { Separator } from '@/ui/separator'
import { SidebarInset, SidebarProvider, useSidebar } from '@/ui/sidebar'
import { HolidayMoment, useHolidayMoment } from '../holidays/HolidayMoment'
import { isLastPageCandidate, LAST_PAGE_KEY } from '../start-page'
import { AppSidebar, SidebarToggle } from './AppSidebar'
import { useScrollRestoration } from './scroll-restoration'
import { Tour } from './Tour'

function ShellInset({ programId, children }: { programId: string; children: ReactNode }) {
  const { open, isMobile } = useSidebar()
  const beside = open && !isMobile
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  useScrollRestoration(scroller)
  const { playing, snow } = useHolidayMoment(programId)
  return (
    // Pages lay out by this width (`@page-lg/main:`), not the window's: the sidebar and the
    // assistant panel take part of it. On the inset so the top row's page tools follow it too.
    <SidebarInset
      data-snow={snow}
      className="@container/main relative h-full min-w-0 overflow-hidden [anchor-name:--page-content]"
    >
      <header
        data-window-bar
        className={cn(
          'group/shell-header flex h-12 shrink-0 items-center gap-2 app-window:h-(--window-bar)',
          // One bar with the top of the rail, under macOS's buttons (`SidebarWindowBar`).
          !beside && 'mac-window:border-b',
        )}
      >
        <div
          className={cn(
            'flex min-w-0 items-center gap-2 px-4 app-window:gap-1',
            // Past the window's buttons, which reach over a collapsed sidebar.
            !beside && 'app-window:pl-[max(1rem,calc(var(--titlebar-x)-var(--sidebar-rail)))]',
          )}
          style={
            { '--sidebar-rail': isMobile ? '0px' : 'var(--sidebar-width-icon)' } as CSSProperties
          }
        >
          {/* In the app's window it is at the top of the open sidebar. */}
          {beside && desktopApp() ? null : <SidebarToggle className="-ml-1" />}
          <HistoryButtons />
          {/* Before a page's breadcrumb (`PageHeader`): 8px on both sides. */}
          <Separator
            orientation="vertical"
            className="-mr-4 hidden data-vertical:h-4 data-vertical:self-center group-has-data-shell-breadcrumb/shell-header:block"
          />
        </div>
        <div
          ref={setToolbar}
          data-shell-toolbar
          className="flex min-w-0 flex-1 items-center gap-1 pr-4 app-window:pr-[calc(1rem+var(--titlebar-right))]"
        />
      </header>
      <HolidayMoment playing={playing} />
      <div ref={scroller} className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <ShellToolbarSlot value={toolbar}>{children}</ShellToolbarSlot>
      </div>
    </SidebarInset>
  )
}

/**
 * Keeps the page on screen while the start page is "last page" (M11 `start_page`): only pages the
 * sidebar opens, not the term wizard, an import or settings.
 */
function useRememberLastPage(programId: string) {
  const pathname = useLocation({ select: (l) => l.pathname })
  const pageIds = usePages({ kind: 'program', programId }).map((page) => page.id)
  const remember =
    usePreferences().data?.start_page === 'last' &&
    isLastPageCandidate(pathname, programId, pageIds)
  const [last, setLast] = useUiPref<string | null>(LAST_PAGE_KEY, null, { scope: programId })
  useEffect(() => {
    if (remember && last !== pathname) setLast(pathname)
  }, [remember, last, pathname, setLast])
}

/**
 * The signed-in app around a Program's pages on a computer: the sidebar, the content and the
 * assistant panel docked on the right. Phones get `app/mobile/MobileShell` instead (M17).
 */
export function AppShell({ programId, children }: { programId: string; children: ReactNode }) {
  // Until the UI preferences load, the last value this browser saw, as the boot screen drew it.
  const [mirrored] = useState(readCollapsedMirror)
  const [collapsed, setCollapsed] = useUiPref('layout.sidebar_collapsed', mirrored)
  useEffect(() => writeCollapsedMirror(collapsed), [collapsed])
  // The assistant (M12) docks beside the content when it is installed.
  const Dock = useModules().find((module) => module.assistant)?.assistant?.Dock ?? Fragment
  useRememberLastPage(programId)
  return (
    <SidebarProvider
      open={!collapsed}
      onOpenChange={(open) => setCollapsed(!open)}
      className="h-dvh min-h-0"
    >
      <AppSidebar programId={programId} />
      <Dock>
        <ShellInset programId={programId}>{children}</ShellInset>
      </Dock>
      <Tour />
    </SidebarProvider>
  )
}
