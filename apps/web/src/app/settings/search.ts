import type { SettingsSchemaOut } from '@semestra/api-client'
import type { QueryClient } from '@tanstack/react-query'
import { getLocale, locales, type Locale } from '@/paraglide/runtime'
import { type Matchable, matchScore } from '../commands/rank'
import type { PinyinInitials } from '../commands/pinyin'
import type {
  Message,
  SettingsGroup,
  SettingsLevel,
  SettingsSearchRow,
  SettingsSectionContribution,
} from '../extensions'
import { type NavGroup, groupTitle, inLocale } from './groups'
import { namespaceQueries } from './namespace-queries'
import { type JsonSchema, describeFields } from './schema'
import { fieldDescription, fieldLabel, optionLabel } from './texts'

// Settings search (M11 §5.2): a static index of every group, section and row the sidebar lists,
// matched like the command palette. Typing renders only the results: no section is mounted and
// nothing is requested. The index comes from the sections' declarations: a namespace section's
// rows from its schema and texts, a custom section's from its `search` rows.

/** What the index is built from, loaded when the search box is focused. */
export type SearchData = {
  /** The rows each custom section declares, by section id. */
  rows: ReadonlyMap<string, readonly SettingsSearchRow[]>
  /** The namespaces' schemas, the same list (and query) the generated forms read. */
  schemas: readonly SettingsSchemaOut[]
}

/** Loads the custom sections' rows and the namespace schemas; parts that fail are left out. */
export async function loadSearchData(
  sections: readonly SettingsSectionContribution[],
  queryClient: QueryClient,
): Promise<SearchData> {
  const custom = sections.filter((section) => section.search)
  const [rows, schemas] = await Promise.all([
    Promise.all(
      custom.map(async (section) => {
        const found = await section.search?.().catch(() => [])
        return [section.id, found ?? []] as const
      }),
    ),
    queryClient
      .ensureQueryData(namespaceQueries('', { scope_type: 'account' }).schemas)
      .then((list) => list.items)
      .catch(() => []),
  ])
  return { rows: new Map(rows), schemas }
}

/** The groups of one heading of the results, in the sidebar's order. */
export type SearchRun = {
  /** The heading: a cluster of the account settings, the Program, "Terms & courses". */
  heading: string
  level: SettingsLevel
  groups: readonly NavGroup[]
  /** The term or course the level is about, named in front of the group. */
  scopeName?: string
}

/** One result: a group, a section or a row. */
export type SearchEntry = Matchable & {
  key: string
  heading: string
  level: SettingsLevel
  group: SettingsGroup
  /** The section a section or row result opens. */
  section?: string
  row?: string
  /** Where it sits ("General · Appearance"), the second line of a result. */
  place: string
}

const otherLocales = (): Locale[] => locales.filter((locale) => locale !== getLocale())

/** A message in the other languages, matched as keywords. */
const elsewhere = (message: Message | undefined): string[] =>
  message ? otherLocales().map((locale) => inLocale(message, locale)) : []

/** A message in every language. */
const everywhere = (message: Message): string[] =>
  locales.map((locale) => inLocale(message, locale))

type FoundRow = { id: string; title: string; subtitle?: string; keywords: string[] }

/** The rows of a namespace section, from its schema: field names, help lines and choices. */
function namespaceRows(
  section: SettingsSectionContribution,
  schemas: readonly SettingsSchemaOut[],
): FoundRow[] {
  const namespace = section.namespace
  const definition = schemas.find((item) => item.namespace === namespace)
  if (namespace === undefined || !definition) return []
  return describeFields(definition.json_schema as JsonSchema, section.fields).map((field) => ({
    id: field.key,
    title: fieldLabel(namespace, field.key),
    subtitle: fieldDescription(namespace, field.key),
    keywords: [
      ...otherLocales().flatMap((locale) => [
        fieldLabel(namespace, field.key, locale),
        fieldDescription(namespace, field.key, undefined, locale) ?? '',
      ]),
      ...locales.flatMap((locale) =>
        field.options.map((option) => optionLabel(namespace, field.key, option, undefined, locale)),
      ),
    ].filter(Boolean),
  }))
}

/** The rows a custom section declares. */
const declaredRows = (rows: readonly SettingsSearchRow[]): FoundRow[] =>
  rows.map((row) => ({
    id: row.id,
    title: row.label(),
    subtitle: row.description?.(),
    keywords: [
      ...elsewhere(row.label),
      ...elsewhere(row.description),
      ...(row.options ?? []).flatMap(everywhere),
      ...(row.keywords ?? []),
    ],
  }))

/**
 * Every entry search can find, in the sidebar's order: each group, each titled section and each
 * row. Texts are in the interface's language, with the other languages as keywords; where an
 * entry sits is its `context`, which helps a query of several words but never matches alone.
 */
export function buildIndex(runs: readonly SearchRun[], data: SearchData): SearchEntry[] {
  const entries: SearchEntry[] = []
  for (const { heading, level, groups, scopeName } of runs) {
    const scope = scopeName ? [scopeName] : []
    for (const group of groups) {
      const title = groupTitle(group.id, level)
      const groupContext = locales.map((locale) => groupTitle(group.id, level, locale))
      // A section that is its group's page (`untitled`) is found as the group.
      const page = group.sections.find((section) => section.untitled)
      entries.push({
        key: `${level}:${group.id}`,
        heading,
        level,
        group: group.id,
        title,
        subtitle: page?.description?.(),
        keywords: [
          ...otherLocales().map((locale) => groupTitle(group.id, level, locale)),
          ...elsewhere(page?.description),
        ],
        context: scope,
        place: scope.join(' · '),
      })
      for (const section of group.sections) {
        if (!section.untitled) {
          entries.push({
            key: `${level}:${section.id}`,
            heading,
            level,
            group: group.id,
            section: section.id,
            title: section.title(),
            subtitle: section.description?.(),
            keywords: [...elsewhere(section.title), ...elsewhere(section.description)],
            context: [...scope, ...groupContext],
            place: [...scope, title].join(' · '),
          })
        }
        const sectionContext = section.untitled ? [] : everywhere(section.title)
        const place = [...scope, title, ...(section.untitled ? [] : [section.title()])].join(' · ')
        const rows =
          section.namespace !== undefined
            ? namespaceRows(section, data.schemas)
            : declaredRows(data.rows.get(section.id) ?? [])
        for (const row of rows) {
          entries.push({
            ...row,
            key: `${level}:${section.id}.${row.id}`,
            heading,
            level,
            group: group.id,
            section: section.id,
            row: row.id,
            context: [...scope, ...groupContext, ...sectionContext],
            place,
          })
        }
      }
    }
  }
  return entries
}

/**
 * The entries matching `query`, under their headings in the sidebar's order; within a heading the
 * best matches first, equals in the sidebar's order.
 */
export function searchIndex(
  entries: readonly SearchEntry[],
  query: string,
  initials: PinyinInitials | undefined,
): SearchEntry[] {
  const headings = [...new Set(entries.map((entry) => entry.heading))]
  return entries
    .map((entry, index) => ({
      entry,
      index,
      heading: headings.indexOf(entry.heading),
      score: matchScore(entry, query, initials),
    }))
    .filter((found) => found.score > 0)
    .sort((a, b) => a.heading - b.heading || b.score - a.score || a.index - b.index)
    .map((found) => found.entry)
}

/** The words of a query, lowercased. */
export function searchWords(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean)
}

/** `text` cut into the parts that hold a word of the query and those that do not. */
export function markWords(
  text: string,
  words: readonly string[],
): { text: string; hit: boolean }[] {
  const lower = text.toLowerCase()
  const hit = Array.from({ length: text.length }, () => false)
  for (const word of words) {
    for (let at = lower.indexOf(word); at >= 0; at = lower.indexOf(word, at + word.length)) {
      hit.fill(true, at, at + word.length)
    }
  }
  const parts: { text: string; hit: boolean }[] = []
  for (let i = 0; i < text.length; i++) {
    const last = parts.at(-1)
    if (last && last.hit === hit[i]) last.text += text[i]
    else parts.push({ text: text[i] ?? '', hit: hit[i] ?? false })
  }
  return parts
}

/** Whether a text holds a word of the query. */
export function holdsWord(text: string | undefined, words: readonly string[]): boolean {
  const lower = text?.toLowerCase() ?? ''
  return words.some((word) => lower.includes(word))
}

/** How long the row a result opens stays highlighted. */
export const HIGHLIGHT_MS = 1500

const FOCUSABLE = 'input, select, textarea, button, a[href], [tabindex]'

/**
 * Shows the target of `#<id>` once it is in `root` (a group's sections may fill in after it
 * shows). A section is scrolled to the top; a row a search result opens (`<section>.<row>`) is
 * scrolled to the middle, highlighted for a moment (`data-search-target`, styled in `theme.css`)
 * and its control focused. Returns the cleanup.
 */
export function revealTarget(root: HTMLElement, id: string): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let frame = 0
  let shown: HTMLElement | undefined
  const show = (element: HTMLElement) => {
    if (!id.includes('.')) {
      element.scrollIntoView()
      return
    }
    shown = element
    element.scrollIntoView({ block: 'center' })
    element.setAttribute('data-search-target', '')
    timer = setTimeout(() => element.removeAttribute('data-search-target'), HIGHLIGHT_MS)
    // A frame later: a control's own roving focus (a radio group's checked choice) is set by then.
    frame = requestAnimationFrame(() => {
      const control = [element, ...element.querySelectorAll<HTMLElement>(FOCUSABLE)].find(
        (candidate) =>
          candidate.matches(FOCUSABLE) &&
          candidate.tabIndex >= 0 &&
          !candidate.hasAttribute('disabled') &&
          candidate.getAttribute('type') !== 'hidden',
      )
      control?.focus({ preventScroll: true })
    })
  }
  const find = () => root.ownerDocument.getElementById(id) ?? undefined
  let observer: MutationObserver | undefined
  const found = find()
  if (found) show(found)
  else {
    observer = new MutationObserver(() => {
      const element = find()
      if (!element) return
      observer?.disconnect()
      show(element)
    })
    observer.observe(root, { childList: true, subtree: true })
  }
  return () => {
    observer?.disconnect()
    clearTimeout(timer)
    cancelAnimationFrame(frame)
    shown?.removeAttribute('data-search-target')
  }
}
