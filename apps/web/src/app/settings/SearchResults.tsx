import type { KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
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
import { useModules } from '../registry'
import {
  type SearchData,
  type SearchEntry,
  buildIndex,
  holdsWord,
  markWords,
  searchIndex,
  searchRuns,
  searchWords,
} from './search'

const RESULT = 'data-search-result'

type Props = {
  /**
   * The index's sources, loaded when the search box was focused; undefined until they are in for
   * the listed scopes.
   */
  data: SearchData | undefined
  /**
   * The Program, term and course the sidebar lists, by name (left out: not listed). Plain values,
   * so the index is built once for them and the data, not again on every key.
   */
  program: string | undefined
  term: string | undefined
  course: string | undefined
  query: string
  /** The pinyin dictionary, once in (`usePinyinQuery` in `SettingsBody`). */
  initials: PinyinInitials | undefined
  /** A Latin query waits for the dictionary. */
  awaiting: boolean
  /** The result opened last, shown as the current one. */
  active?: string
  onOpen: (entry: SearchEntry) => void
  /** ↑ on the first result goes back to the search box. */
  onLeave: () => void
  /** Esc on a result empties the search (the dialog stays open) and goes back to the box. */
  onClear: () => void
  /** The live region (`role="status"`) that says how many results there are. */
  status: HTMLElement | null
}

/**
 * The settings search results in place of the sidebar's navigation (M11 §5.2): under the
 * sidebar's headings, each result is its name (the words found in the accent color) over where it
 * sits, or over its help line when only that holds the words. Like the sidebar it replaces, the
 * list is one Tab stop (the result opened last, else the first); ↑ ↓ Home End move, Enter opens,
 * Esc empties the search.
 */
export function SearchResults({ data, program, term, course, ...props }: Props) {
  const modules = useModules()
  const sections = modules.flatMap((module) => module.settingsSections ?? [])
  // Built here, apart from the query, so typing only matches it (M11 §5.2).
  const index = data && buildIndex(searchRuns(sections, { program, term, course }), data)
  return <Results index={index} {...props} />
}

function Results({
  index,
  query,
  initials,
  awaiting,
  active,
  onOpen,
  onLeave,
  onClear,
  status,
}: Omit<Props, 'data' | 'program' | 'term' | 'course'> & {
  index: readonly SearchEntry[] | undefined
}) {
  const words = searchWords(query)
  const found = index ? searchIndex(index, query, initials) : []
  // One loading state, for the screen reader's count and the row alike: nothing found yet while
  // the index's sources (a second at most) or the pinyin dictionary for a Latin query are on their
  // way. What is found by the characters themselves shows meanwhile.
  const empty = index === undefined || awaiting ? m.common_loading() : m.settings_search_empty()
  const count = status
    ? createPortal(
        found.length > 0 ? m.settings_search_count({ count: found.length }) : empty,
        status,
      )
    : null
  if (found.length === 0) {
    return (
      <>
        {count}
        <p className="px-4 py-2 text-xs text-muted-foreground">{empty}</p>
      </>
    )
  }
  const headings = [...new Set(found.map((entry) => entry.heading))]
  // The result that takes Tab: the one opened last while it is listed, else the first.
  const tabStop = found.some((entry) => entry.key === active) ? active : found[0]?.key
  const keys = (event: KeyboardEvent<HTMLElement>) => {
    // Like Esc in the box: it empties the search, and stops there so the dialog stays open.
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClear()
    } else moveFocus(event, onLeave)
  }
  return (
    <nav aria-label={m.settings_search_results()} className="pb-2">
      {count}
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
                        tabIndex={entry.key === tabStop ? 0 : -1}
                        className="h-auto min-h-9 flex-col items-start justify-center gap-0.5 py-1.5"
                        onClick={() => onOpen(entry)}
                        onKeyDown={keys}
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

/** ↑ ↓ Home End move between the results; ↑ on the first goes back to the search box; Tab leaves. */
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
