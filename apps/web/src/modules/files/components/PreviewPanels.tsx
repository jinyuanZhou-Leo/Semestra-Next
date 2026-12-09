import type { OutlineEntry } from '@semestra/api-client'
import { Suspense } from 'react'
import { SEGMENT, SEGMENTED } from '@/lib/segmented'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Item, ItemContent, ItemTitle } from '@/ui/item'
import { Skeleton } from '@/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/ui/toggle-group'
import { LazyPdfThumbnails } from './LazyPdfThumbnails'
import type { PdfPages } from './PdfViewer'

/** The entry the reader is in: the last one starting on or before the current page. */
export function currentEntry(entries: readonly OutlineEntry[], page: number): number {
  let found = -1
  entries.forEach((entry, index) => {
    if (entry.page <= page) found = index
  })
  return found
}

/** The file's headings (M07 `files.document.outline`), indented by level; a click goes there. */
export function PreviewOutline({
  entries,
  page,
  onOpen,
}: {
  entries: readonly OutlineEntry[]
  page: number
  onOpen: (page: number) => void
}) {
  const top = Math.min(...entries.map((entry) => entry.level))
  const active = currentEntry(entries, page)
  return (
    <nav
      aria-label={m.files_preview_contents()}
      className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-3 pb-4"
    >
      {entries.map((entry, index) => (
        <Item
          // Headings can repeat; their order never changes.
          // oxlint-disable-next-line react/no-array-index-key
          key={index}
          size="xs"
          // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the title is its content
          render={<button type="button" onClick={() => onOpen(entry.page)} />}
          aria-current={index === active ? 'location' : undefined}
          // The whole title, for one cut short.
          title={entry.title}
          className={cn(
            'w-full flex-nowrap text-left hover:bg-background/60',
            index === active && 'bg-background hover:bg-background',
          )}
          style={{ paddingLeft: 8 + Math.min(entry.level - top, 3) * 14 }}
        >
          <ItemContent className="min-w-0">
            <ItemTitle className={cn('w-full', index !== active && 'font-normal')}>
              <span className="line-clamp-2 [overflow-wrap:anywhere]">{entry.title}</span>
            </ItemTitle>
          </ItemContent>
          <span className="w-7 shrink-0 text-right text-xs text-muted-foreground tabular-nums">
            {entry.page}
          </span>
        </Item>
      ))}
    </nav>
  )
}

/**
 * The sidebar while what it shows is being read: thumbnails' shapes or contents lines, as paper on
 * the sidebar's grey (the shapes stand out the way the pages will).
 */
export function SidebarSkeleton({ pages }: { pages: boolean }) {
  return (
    <div aria-busy className="flex min-h-0 flex-1 flex-col items-center gap-3 overflow-hidden px-3">
      {pages
        ? [0, 1, 2].map((n) => (
            <Skeleton key={n} className="aspect-[210/297] w-28 rounded-sm bg-background" />
          ))
        : [0, 1, 2, 3, 4].map((n) => <Skeleton key={n} className="h-5 w-full bg-background" />)}
    </div>
  )
}

/** A PDF's pages as thumbnails; their shapes until the document is read. */
export function PageThumbnails({
  pages,
  page,
  marks,
  onGo,
}: {
  pages: PdfPages | null
  page: number
  marks: ReadonlySet<number>
  onGo: (page: number) => void
}) {
  if (!pages) return <SidebarSkeleton pages />
  return (
    <Suspense fallback={<SidebarSkeleton pages />}>
      <LazyPdfThumbnails pages={pages} page={page} marks={marks} onGo={onGo} />
    </Suspense>
  )
}

/** The sidebar of a file without headings. */
export function NoOutline() {
  return <p className="px-5 text-xs text-muted-foreground">{m.files_preview_no_outline()}</p>
}

export type SidebarTab = 'thumbnails' | 'contents'

/**
 * The sidebar of a PDF shown as itself: its pages as thumbnails, or its contents (the PDF's own
 * bookmarks, else the headings read from it), picked at the top like Preview or Acrobat.
 */
export function PdfSidebar({
  tab,
  onTab,
  pages,
  page,
  marks,
  onGo,
  contents,
}: {
  tab: SidebarTab
  onTab: (tab: SidebarTab) => void
  pages: PdfPages | null
  page: number
  marks: ReadonlySet<number>
  onGo: (page: number) => void
  /** The entries; null while they are being read. */
  contents: readonly OutlineEntry[] | null
}) {
  return (
    <>
      <div className="flex justify-center px-3 pb-3">
        <ToggleGroup
          aria-label={m.files_preview_sidebar_show()}
          value={[tab]}
          onValueChange={(next: string[]) => {
            const picked = next[0]
            if (picked === 'thumbnails' || picked === 'contents') onTab(picked)
          }}
          className={cn(SEGMENTED, 'w-full bg-foreground/[0.06] *:flex-1')}
        >
          <ToggleGroupItem value="thumbnails" className={SEGMENT}>
            {m.files_preview_tab_thumbnails()}
          </ToggleGroupItem>
          <ToggleGroupItem value="contents" className={SEGMENT}>
            {m.files_preview_contents()}
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      {tab === 'thumbnails' ? (
        <PageThumbnails pages={pages} page={page} marks={marks} onGo={onGo} />
      ) : contents === null ? (
        <SidebarSkeleton pages={false} />
      ) : contents.length > 0 ? (
        <PreviewOutline entries={contents} page={page} onOpen={onGo} />
      ) : (
        <NoOutline />
      )}
    </>
  )
}
