import { PanelLeft, X } from 'lucide-react'
import { useRef, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/ui/dialog'
import { Separator } from '@/ui/separator'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { passFocusToFile, PREVIEW_BODY } from '../preview-focus'

/**
 * The frame every file preview shares (course files, Canvas files), M07 §6.1: a large dialog
 * whose top bar has the contents button, the name and "PDF document · 2.4 MB", then the file's
 * actions (open elsewhere, download: icons, as reading is the point here), the tools for reading
 * it (view switch, search), the buttons of the panels on the right, and close. Below:
 * an optional contents panel on the left, the file, and an optional panel on the right (search
 * results, or a panel another module adds, such as Sem).
 */
export function PreviewShell({
  open,
  onOpenChange,
  onOpenChangeComplete,
  title,
  meta,
  actions,
  tools,
  panels,
  sidebar,
  sidebarOpen = false,
  onSidebarOpenChange,
  aside,
  asideClassName,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Forget the file once the dialog has closed (`useDialogTarget`), not before. */
  onOpenChangeComplete?: (open: boolean) => void
  title: string
  meta?: string | null
  /** What can be done with the file: secondary buttons first, the main one (download) last. */
  actions?: ReactNode
  /** How to read it: the view switch and the search box, next to each other. */
  tools?: ReactNode
  /** Buttons that open a panel on the right (Sem): at the right end, next to that panel, as the
   * contents button sits at the left end next to the contents. */
  panels?: ReactNode
  /** The left panel (contents); with it comes a button to show or hide it. */
  sidebar?: ReactNode
  sidebarOpen?: boolean
  onSidebarOpenChange?: (open: boolean) => void
  /** The right panel, shown while there is something in it (search results). */
  aside?: ReactNode
  /** The right panel's width, when wider than the search results' (a conversation). */
  asideClassName?: string
  children: ReactNode
}) {
  // The file takes the focus on opening (`usePreviewFocus`), not the first button in the bar.
  const body = useRef<HTMLDivElement>(null)
  const sidebarLabel = sidebarOpen
    ? m.files_preview_hide_contents()
    : m.files_preview_show_contents()
  return (
    <Dialog open={open} onOpenChange={onOpenChange} onOpenChangeComplete={onOpenChangeComplete}>
      <DialogContent
        showCloseButton={false}
        initialFocus={body}
        className="flex h-[calc(100dvh-3rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(96rem,calc(100vw-3rem))]"
      >
        <header className="flex h-16 shrink-0 items-center gap-2 border-b px-4">
          {sidebar ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={sidebarLabel}
                    aria-pressed={sidebarOpen}
                    className="aria-pressed:bg-muted"
                    onClick={() => onSidebarOpenChange?.(!sidebarOpen)}
                  />
                }
              >
                <PanelLeft aria-hidden />
              </TooltipTrigger>
              <TooltipContent>{sidebarLabel}</TooltipContent>
            </Tooltip>
          ) : null}
          <div className="ml-1 min-w-0 flex-1">
            <DialogTitle className="truncate text-base">{title}</DialogTitle>
            <DialogDescription className="min-h-4 truncate text-xs">
              {meta || ' '}
            </DialogDescription>
          </div>
          {actions}
          {actions && tools ? (
            <Separator
              orientation="vertical"
              className="mx-1 data-vertical:h-5 data-vertical:self-center"
            />
          ) : null}
          {tools}
          {panels && (actions || tools) ? (
            <Separator
              orientation="vertical"
              className="mx-1 data-vertical:h-5 data-vertical:self-center"
            />
          ) : null}
          {panels}
          <DialogClose
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                className="ml-1 bg-secondary"
                aria-label={m.common_close()}
              />
            }
          >
            <X aria-hidden />
          </DialogClose>
        </header>
        <div className="flex min-h-0 flex-1">
          {/* The panels slide open and shut (their width changes), so the file beside them
          moves with them instead of jumping; a closed panel is out of the tab order. */}
          {sidebar ? (
            <aside
              inert={!sidebarOpen}
              className={cn(
                'shrink-0 overflow-hidden border-r transition-[width,border-color] duration-200 ease-out motion-reduce:transition-none',
                sidebarOpen ? 'w-64' : 'w-0 border-transparent',
              )}
            >
              <div className="flex h-full w-64 flex-col">{sidebar}</div>
            </aside>
          ) : null}
          <div
            ref={body}
            tabIndex={-1}
            {...{ [PREVIEW_BODY]: '' }}
            onFocus={passFocusToFile}
            className="relative flex min-w-0 flex-1 flex-col bg-muted outline-none"
          >
            {children}
          </div>
          <aside
            inert={!aside}
            className={cn(
              'shrink-0 overflow-hidden border-l transition-[width,border-color] duration-200 ease-out motion-reduce:transition-none',
              aside ? cn('w-80', asideClassName) : 'w-0 border-transparent',
            )}
          >
            <div className="flex h-full w-full min-w-80 flex-col">{aside}</div>
          </aside>
        </div>
      </DialogContent>
    </Dialog>
  )
}
