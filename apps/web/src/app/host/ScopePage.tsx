import { useQueryClient } from '@tanstack/react-query'
import { FileQuestion } from 'lucide-react'
import { createElement, useState } from 'react'
import { createPortal } from 'react-dom'
import { toast } from 'sonner'
import { FileDropOverlay } from '@/components/FileDropOverlay'
import { accepts, useFileDrag } from '@/lib/file-drop'
import { m } from '@/paraglide/messages'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/ui/empty'
import { Spinner } from '@/ui/spinner'
import { Board } from '../board/on-demand'
import { pageComponent, type Scope } from '../extensions'
import { useFileDrops, usePageStatuses } from '../registry'
import { PluginBoundary } from './PluginBoundary'

/**
 * Renders the page `pageId` of a scope (its component, or the board it names), or an
 * "unavailable" state for unknown ids (M00 §4.3).
 */
export function ScopePage({ scope, pageId }: { scope: Scope; pageId: string }) {
  const entry = usePageStatuses(scope).find((p) => p.page.id === pageId)
  if (entry?.status === 'pending') {
    return (
      <output className="flex items-center justify-center py-12">
        <Spinner aria-label={m.common_loading()} />
      </output>
    )
  }
  const page = entry?.status === 'available' ? entry.page : undefined
  const Page = page && pageComponent(page, scope.kind)
  // A board page has no component of its own: the host renders the board it names.
  const content = page?.board ? (
    <Board scope={scope} board={page.board} />
  ) : Page ? (
    // A component looked up, not made, here: the same one on every render.
    createElement(Page, { scope })
  ) : null
  if (!content) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FileQuestion aria-hidden />
          </EmptyMedia>
          <EmptyTitle>{m.host_page_unavailable_title()}</EmptyTitle>
          <EmptyDescription>{m.host_page_unavailable_description()}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }
  return (
    <>
      <PageFileDrop scope={scope} pageId={pageId} />
      <PluginBoundary key={`${pageId}:${JSON.stringify(scope)}`}>{content}</PluginBoundary>
    </>
  )
}

/**
 * Files dragged onto the page's area that something takes (`fileDrops`, e.g. a syllabus onto the
 * gradebook): the drop overlay covers the area and says what dropping does. Only the page's area
 * is the drop zone, so the sidebar, the assistant panel and an open dialog keep their own drops.
 * Files no contribution takes are refused with the same toast as a drop zone's.
 */
function PageFileDrop({ scope, pageId }: { scope: Scope; pageId: string }) {
  const queryClient = useQueryClient()
  const drops = useFileDrops(scope, pageId)
  // The page's area: the element this one is rendered in.
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const onDrop = (files: File[]) => {
    const drop = drops.find((d) => files.every((file) => accepts(d.accept, file)))
    if (drop) drop.onDrop(scope, files)
    else for (const file of files) toast.error(m.common_file_type_unsupported({ name: file.name }))
  }
  const types = useFileDrag(onDrop, drops.length > 0 ? (anchor?.parentElement ?? null) : null)
  const drop = types && drops.find((d) => types.every((type) => accepts(d.accept, { type })))
  return (
    <span ref={setAnchor} hidden>
      {drop
        ? createPortal(
            <div ref={fitToVisibleArea(anchor)} className="pointer-events-none fixed z-20">
              <FileDropOverlay label={drop.label(scope, queryClient)} className="inset-0" />
            </div>,
            document.body,
          )
        : null}
    </span>
  )
}

/**
 * Lays the drop overlay over the part of the page's area that is on screen: within its padding,
 * and only as tall as the scrolling area shows of it, so the frame never runs past the window.
 * Follows the area while it scrolls or the window resizes.
 */
function fitToVisibleArea(anchor: HTMLElement | null) {
  return (el: HTMLDivElement | null) => {
    const area = anchor?.parentElement
    if (!el || !area) return
    let scroller: HTMLElement | null = area
    while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) {
      scroller = scroller.parentElement
    }
    const fit = () => {
      const box = area.getBoundingClientRect()
      const view = scroller?.getBoundingClientRect() ?? new DOMRect(0, 0, innerWidth, innerHeight)
      const top = Math.max(box.top, view.top) + 8
      const bottom = Math.min(box.bottom, view.bottom) - 12
      Object.assign(el.style, {
        left: `${box.left + 16}px`,
        width: `${box.width - 32}px`,
        top: `${top}px`,
        height: `${Math.max(bottom - top, 0)}px`,
      })
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(area)
    if (scroller) observer.observe(scroller)
    addEventListener('scroll', fit, true)
    addEventListener('resize', fit)
    return () => {
      observer.disconnect()
      removeEventListener('scroll', fit, true)
      removeEventListener('resize', fit)
    }
  }
}
