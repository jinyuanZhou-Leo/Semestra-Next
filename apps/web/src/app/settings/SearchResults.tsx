import { type KeyboardEvent, use } from 'react'
import { m } from '@/paraglide/messages'
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@/ui/sidebar'
import type { PinyinInitials } from '../commands/pinyin'
import {
  type SearchData,
  type SearchEntry,
  type SearchRun,
  buildIndex,
  holdsWord,
  markWords,
  searchIndex,
  searchWords,
} from './search'

const RESULT = 'data-search-result'

type Props = {
  /** The index's sources, loaded when the search box was focused. */
  data: Promise<SearchData>
  runs: readonly SearchRun[]
  query: string
  initials: PinyinInitials | undefined
  /** The result opened last, shown as the current one. */
  active?: string
  onOpen: (entry: SearchEntry) => void
  /** ↑ on the first result goes back to the search box. */
  onLeave: () => void
}

/**
 * The settings search results in place of the sidebar's navigation (M11 §5.2): under the
 * sidebar's headings, each result is its name (the words found in the accent color) over where it
 * sits, or over its help line when only that holds the words. ↑ ↓ move, Enter opens.
 */
export function SearchResults({ data, runs, query, initials, active, onOpen, onLeave }: Props) {
  const index = buildIndex(runs, use(data))
  const words = searchWords(query)
  const found = searchIndex(index, query, initials)
  if (found.length === 0) {
    return <p className="px-4 py-2 text-xs text-muted-foreground">{m.settings_search_empty()}</p>
  }
  const headings = [...new Set(found.map((entry) => entry.heading))]
  return (
    <nav aria-label={m.settings_search_results()} className="pb-2">
      {headings.map((heading) => (
        <SidebarGroup key={heading}>
          <SidebarGroupLabel>{heading}</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {found
                .filter((entry) => entry.heading === heading)
                .map((entry) => {
                  // Only the help line holds the words: it is shown in place of where it sits.
                  const help =
                    entry.subtitle &&
                    !holdsWord(entry.title, words) &&
                    holdsWord(entry.subtitle, words)
                      ? snippet(entry.subtitle, words)
                      : undefined
                  const second = help ?? entry.place
                  return (
                    <SidebarMenuItem key={entry.key}>
                      <SidebarMenuButton
                        {...{ [RESULT]: '' }}
                        size="lg"
                        isActive={entry.key === active}
                        aria-current={entry.key === active ? 'true' : undefined}
                        className="h-auto min-h-9 flex-col items-start justify-center gap-0.5 py-1.5"
                        onClick={() => onOpen(entry)}
                        onKeyDown={(event) => moveFocus(event, onLeave)}
                      >
                        <span className="w-full truncate">
                          <Marked text={entry.title} words={words} />
                        </span>
                        {second ? (
                          <span className="w-full truncate text-xs font-normal text-muted-foreground">
                            {help ? <Marked text={help} words={words} /> : second}
                          </span>
                        ) : null}
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  )
                })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      ))}
    </nav>
  )
}

function Marked({ text, words }: { text: string; words: readonly string[] }) {
  return markWords(text, words).map((part, i) =>
    part.hit ? (
      // oxlint-disable-next-line react/no-array-index-key -- the parts of one fixed text
      <mark key={i} className="bg-transparent font-medium text-primary">
        {part.text}
      </mark>
    ) : (
      part.text
    ),
  )
}

/** A help line from shortly before its first found word, so the word is not cut off. */
function snippet(text: string, words: readonly string[]): string {
  const lower = text.toLowerCase()
  const at = Math.min(...words.map((word) => lower.indexOf(word)).filter((index) => index >= 0))
  return at > 16 ? `…${text.slice(at - 8)}` : text
}

/** ↑ ↓ Home End move between the results; ↑ on the first goes back to the search box. */
function moveFocus(event: KeyboardEvent<HTMLElement>, leave: () => void) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  const nav = event.currentTarget.closest('nav')
  const items = [...(nav?.querySelectorAll<HTMLElement>(`[${RESULT}]`) ?? [])]
  const at = items.indexOf(event.currentTarget)
  if (at < 0) return
  event.preventDefault()
  if (event.key === 'ArrowUp' && at === 0) {
    leave()
    return
  }
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? items.length - 1
        : Math.min(Math.max(at + (event.key === 'ArrowDown' ? 1 : -1), 0), items.length - 1)
  items[next]?.focus()
}
