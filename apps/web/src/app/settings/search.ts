import { useEffect, useState } from 'react'

/** The highlight registered with `CSS.highlights`; `theme.css` styles `::highlight(settings-search)`. */
const HIGHLIGHT = 'settings-search'

/** The words of a query, lowercased; every one must appear for a section to match. */
export function searchWords(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean)
}

/** Whether a text holds every word (case-insensitive). */
export function matchesWords(text: string, words: readonly string[]): boolean {
  const lower = text.toLowerCase()
  return words.every((word) => lower.includes(word))
}

/** Every occurrence of the words in the text nodes under `root`, as ranges to highlight. */
function wordRanges(root: Node, words: readonly string[]): Range[] {
  const ranges: Range[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent?.toLowerCase() ?? ''
    for (const word of words) {
      for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + word.length)) {
        const range = new Range()
        range.setStart(node, at)
        range.setEnd(node, at + word.length)
        ranges.push(range)
      }
    }
  }
  return ranges
}

const MISS = 'data-search-miss'

/** Whether the text of `element` holds every word. */
const holds = (element: Element | null | undefined, words: readonly string[]) =>
  element ? matchesWords(element.textContent ?? '', words) : false

/**
 * Narrows a matching section to its matching rows (`[data-settings-row]`): a row matches when its
 * own text or the heading of its block holds every word. Rows that do not are marked
 * `data-search-miss` (hidden by `theme.css`), and so are a list or block left without rows and the
 * hairlines that would no longer sit between two rows. Returns the elements still shown, or
 * `undefined` when the whole section stays (its heading matches, it has no rows, or no single row
 * holds every word).
 */
function narrow(section: HTMLElement, words: readonly string[]): Element[] | undefined {
  if (holds(section.querySelector(':scope > header'), words)) return undefined
  const rows = [...section.querySelectorAll('[data-settings-row]')]
  const blockTitle = (row: Element) =>
    row.closest('[data-settings-block]')?.querySelector(':scope > div')
  const hits = rows.filter((row) => holds(row, words) || holds(blockTitle(row), words))
  if (hits.length === 0) return undefined
  for (const row of rows) if (!hits.includes(row)) row.setAttribute(MISS, '')
  for (const list of section.querySelectorAll('[data-settings-rows], [data-settings-block]')) {
    const own = list.querySelectorAll('[data-settings-row]')
    if (own.length > 0 && [...own].every((row) => row.hasAttribute(MISS)))
      list.setAttribute(MISS, '')
  }
  // A hairline stays only between two rows that are both shown.
  for (const list of section.querySelectorAll('[data-settings-rows]')) {
    let afterRow = false
    let pending: Element | undefined
    for (const child of list.children) {
      if (child.getAttribute('data-slot') === 'item-separator') {
        child.setAttribute(MISS, '')
        if (afterRow) pending = child
      } else if (!child.hasAttribute(MISS)) {
        pending?.removeAttribute(MISS)
        pending = undefined
        afterRow = true
      }
    }
  }
  return hits
}

/**
 * Full-text search over rendered settings sections (M11 §5.2): every section to search is
 * rendered under the returned ref, each a `[data-settings-section]` element whose value is its key.
 * A section matches when its text holds every word of the query; within it only the matching rows
 * stay (see `narrow`). The words are highlighted with the CSS Custom Highlight API, so the
 * sections' DOM stays React's apart from the `data-search-miss` marks, which are cleared when the
 * query changes. Sections fill in as their data loads, so the match is redone whenever their text
 * changes.
 *
 * Returns the keys of the matching sections, `undefined` until the first pass has run.
 */
export function useSectionSearch(query: string): {
  ref: (element: HTMLDivElement | null) => void
  matched: ReadonlySet<string> | undefined
} {
  // A callback ref kept in state: the effect follows the element when another level replaces it.
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const [matched, setMatched] = useState<ReadonlySet<string>>()

  useEffect(() => {
    const words = searchWords(query)
    if (!root || words.length === 0) return
    let frame = 0
    const clear = () => {
      for (const element of root.querySelectorAll(`[${MISS}]`)) element.removeAttribute(MISS)
    }
    const run = () => {
      frame = 0
      clear()
      const keys = new Set<string>()
      const ranges: Range[] = []
      for (const section of root.querySelectorAll<HTMLElement>('[data-settings-section]')) {
        if (!holds(section, words)) continue
        keys.add(section.dataset.settingsSection || section.id)
        const shown = narrow(section, words)
        if (!shown) ranges.push(...wordRanges(section, words))
        else {
          for (const row of shown) ranges.push(...wordRanges(row, words))
        }
      }
      if (canHighlight()) CSS.highlights.set(HIGHLIGHT, new Highlight(...ranges))
      setMatched((last) => (last && sameIds(last, keys) ? last : keys))
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(run)
    }
    // Showing or hiding a section or a row changes no text, so attributes are not watched.
    const observer = new MutationObserver(schedule)
    observer.observe(root, { subtree: true, childList: true, characterData: true })
    schedule()
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      clear()
      if (canHighlight()) CSS.highlights.delete(HIGHLIGHT)
    }
  }, [query, root])

  // While a new query is being matched, the last result stays on screen (no blank frame).
  return { ref: setRoot, matched }
}

const canHighlight = () => typeof CSS !== 'undefined' && 'highlights' in CSS

function sameIds(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((id) => b.has(id))
}
