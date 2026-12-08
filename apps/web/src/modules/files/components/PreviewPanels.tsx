import type { OutlineEntry } from '@semestra/api-client'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Item, ItemContent, ItemTitle } from '@/ui/item'
import { Skeleton } from '@/ui/skeleton'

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

/** The sidebar while what it shows is being read: thumbnails' shapes or contents lines. */
export function SidebarSkeleton({ pages }: { pages: boolean }) {
  return (
    <div aria-busy className="flex min-h-0 flex-1 flex-col items-center gap-3 overflow-hidden px-3">
      {pages
        ? [0, 1, 2].map((n) => <Skeleton key={n} className="aspect-[210/297] w-28 rounded-sm" />)
        : [0, 1, 2, 3, 4].map((n) => <Skeleton key={n} className="h-5 w-full" />)}
    </div>
  )
}

/** The sidebar of a file without headings. */
export function NoOutline() {
  return <p className="px-5 text-xs text-muted-foreground">{m.files_preview_no_outline()}</p>
}

/** The sidebar of a PDF that could not be read: no pages to show (the file says why). */
export function NoPages() {
  return <p className="px-5 text-xs text-muted-foreground">{m.files_preview_no_pages()}</p>
}
