import { PanelLeft } from 'lucide-react'
import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react'
import { useWindowTitle } from '@/app/host/window-bar'
import { desktopApp } from '@/lib/desktop'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/dialog'
import { escapeCloses, passFocusToFile, PREVIEW_BODY } from '../preview-focus'
import { PRESSED } from '../preview-ui'

// Below this width of the file's area, the sidebar steps aside (`PreviewShell`).
const NARROW = 960

/**
 * The frame every file preview shares (course files, Canvas files), M07 §6.1: a large dialog with
 * the dialog's own header. Left: the sidebar toggle (thumbnails or contents) and the file's name;
 * middle: `find`; right: what can be done with the file (`actions`), then the dialog's close
 * button. The page bar floats at the bottom of the file (the viewer's). The
 * sidebar and a panel on the right (`aside`: Sem) slide open, and the file moves with them.
 */
export function PreviewShell({
  open,
  onOpenChange,
  onOpenChangeComplete,
  title,
  meta,
  actions,
  find,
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
  /** What can be done with the file: icon buttons (`IconAction`), at the right of the header. */
  actions?: ReactNode
  /** Find in the file (and ask about it), top middle. */
  find?: ReactNode
  /** The left sidebar; none, no button for it. */
  sidebar?: ReactNode
  sidebarOpen?: boolean
  onSidebarOpenChange?: (open: boolean) => void
  /** The right panel, shown while there is something in it. */
  aside?: ReactNode
  /** The right panel's width, when not the default. */
  asideClassName?: string
  children: ReactNode
}) {
  // The file takes the focus on opening (`usePreviewFocus`), not the first button.
  const body = useRef<HTMLDivElement>(null)
  // Too narrow for the sidebar and a readable page (a small window, Sem open beside the file):
  // the sidebar steps aside. It can still be opened here; that lasts until it is wide again, and
  // leaves the remembered choice for wide windows as it was.
  const [narrow, setNarrow] = useState(false)
  const [openNarrow, setOpenNarrow] = useState(false)
  // A ref callback, not an effect: the dialog's content mounts after the shell renders.
  const watchWidth = (element: HTMLDivElement) => {
    body.current = element
    const observer = new ResizeObserver(([entry]) => {
      const now = (entry?.contentRect.width ?? Infinity) < NARROW
      setNarrow(now)
      if (!now) setOpenNarrow(false)
    })
    observer.observe(element)
    return () => {
      observer.disconnect()
      body.current = null
    }
  }
  const opened = narrow ? openNarrow : sidebarOpen
  const toggleSidebar = () => {
    if (narrow) setOpenNarrow(!openNarrow)
    else onSidebarOpenChange?.(!sidebarOpen)
  }
  const showSidebar = Boolean(sidebar) && opened
  // In the desktop app the preview is all of a window (`PreviewWindow`), with the system's buttons.
  const ownWindow = desktopApp() !== undefined
  const Title = ownWindow ? WindowTitle : DialogTitle
  const Description = ownWindow ? 'p' : DialogDescription
  const content = (
    <>
      {/* The outer two grow from nothing by the same share, so the find field sits in the
            middle of the dialog; in a narrow one the buttons keep their room and the title its
            first letters, and the find field narrows (then moves) instead of being covered. */}
      <DialogHeader
        data-window-bar
        className="h-16 shrink-0 flex-row items-center gap-3 px-4 app-window:h-(--window-bar) app-window:pr-[max(1rem,calc(var(--titlebar-right)+0.5rem))] app-window:pl-[max(1rem,calc(var(--titlebar-x,0px)+0.5rem))]"
      >
        <div className="flex min-w-28 flex-1 basis-0 items-center gap-3">
          {sidebar ? (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={opened ? m.files_preview_hide_sidebar() : m.files_preview_show_sidebar()}
              aria-pressed={opened}
              className={PRESSED}
              onClick={toggleSidebar}
            >
              <PanelLeft aria-hidden />
            </Button>
          ) : null}
          <div className="min-w-0">
            <Title className="truncate">{title}</Title>
            <Description className="truncate text-xs text-muted-foreground">
              {meta || ' '}
            </Description>
          </div>
        </div>
        <div className="w-[30rem] min-w-0">{find}</div>
        {/* pe-12 keeps clear of the dialog's own close button, inside the share so both sides match. */}
        <div
          className={cn(
            'flex flex-1 basis-0 items-center justify-end gap-1',
            !ownWindow && 'pe-12',
          )}
        >
          {actions}
        </div>
      </DialogHeader>
      <div className="flex min-h-0 flex-1 border-t">
        <div
          ref={watchWidth}
          tabIndex={-1}
          {...{ [PREVIEW_BODY]: '' }}
          onFocus={passFocusToFile}
          className="relative flex min-w-0 flex-1 bg-muted outline-none"
        >
          <div
            inert={!showSidebar}
            className={cn(
              'shrink-0 overflow-hidden transition-[width] duration-200 ease-out motion-reduce:transition-none',
              showSidebar ? 'w-56' : 'w-0',
            )}
          >
            <div className="flex h-full w-56 flex-col pt-3">{sidebar}</div>
          </div>
          <div className="@container/file relative flex min-w-0 flex-1 flex-col">{children}</div>
        </div>
        <aside
          inert={!aside}
          className={cn(
            'shrink-0 overflow-hidden border-l bg-background transition-[width,border-color] duration-200 ease-out motion-reduce:transition-none',
            aside ? cn('w-80', asideClassName) : 'w-0 border-transparent',
          )}
        >
          <div className="flex h-full w-full min-w-80 flex-col">{aside}</div>
        </aside>
      </div>
    </>
  )
  if (ownWindow) {
    return <WindowFrame body={body}>{content}</WindowFrame>
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next, details) => {
        if (
          !next &&
          details.reason === 'escape-key' &&
          !escapeCloses(details.event, body.current)
        ) {
          details.cancel()
          return
        }
        onOpenChange(next)
      }}
      onOpenChangeComplete={onOpenChangeComplete}
    >
      <DialogContent
        initialFocus={body}
        className="flex h-[calc(100dvh-3rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(96rem,calc(100vw-3rem))]"
      >
        {content}
      </DialogContent>
    </Dialog>
  )
}

function WindowFrame({
  body,
  children,
}: {
  body: RefObject<HTMLElement | null>
  children: ReactNode
}) {
  useEffect(() => body.current?.focus(), [body])
  return <main className="flex h-dvh flex-col bg-background text-sm">{children}</main>
}

function WindowTitle({ children, className }: { children: string; className: string }) {
  useWindowTitle(children)
  return (
    <h1 className={cn('font-heading text-base leading-none font-medium', className)}>{children}</h1>
  )
}
