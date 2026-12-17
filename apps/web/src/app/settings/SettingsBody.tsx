import { useQueryClient } from '@tanstack/react-query'
import { useLocation } from '@tanstack/react-router'
import {
  type CSSProperties,
  type KeyboardEvent,
  Suspense,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react'
import { whenIdle } from '@/lib/when-settled'
import { courseLabel } from '@/modules/academics/color'
import { SearchInput } from '@/components/SearchInput'
import { m } from '@/paraglide/messages'
import { DialogDescription, DialogTitle } from '@/ui/dialog'
import { Empty, EmptyHeader, EmptyTitle } from '@/ui/empty'
import { NativeSelect, NativeSelectOptGroup, NativeSelectOption } from '@/ui/native-select'
import { ScrollArea } from '@/ui/scroll-area'
import { Sidebar, SidebarContent, SidebarHeader, SidebarProvider } from '@/ui/sidebar'
import { usePinyinInitials } from '../commands/pinyin'
import { type Scope, type SettingsGroup, type SettingsLevel, preload } from '../extensions'
import { useModules } from '../registry'
import {
  CLUSTER_TITLES,
  type NavGroup,
  buildNavigation,
  clusterNavigation,
  groupTitle,
  resolveGroup,
} from './groups'
import { loadSections, sectionsReady } from './prefetch'
import { useReadyValue } from './ready'
import { type PathIds, type SettingsPath, scopeIdAt, useSettingsPath } from './scope-path'
import {
  type SearchData,
  type SearchEntry,
  type SearchRun,
  loadSearchData,
  revealTarget,
  searchWords,
} from './search'
import { SearchResults } from './SearchResults'
import { type NavLevels, SettingsNav } from './SettingsNav'
import { PANE_TITLE_ID, SettingsSections } from './SettingsSections'
import { type SettingsTarget, useSettingsDialog } from './use-settings-dialog'

export type Params = { programId?: string; termId?: string; courseId?: string }

const LEVELS = ['account', 'program', 'term', 'course'] as const

/** The group in the pane, which follows the one picked once its code and data are in. */
type Shown = {
  key: string
  level: SettingsLevel
  scope: Scope | undefined
  scopeId: string | undefined
  group: SettingsGroup
}

/** The scope each level's sections get; a level without one (no term picked) is not listed. */
function levelScopes(path: SettingsPath): Record<SettingsLevel, Scope | undefined> {
  const { program, term, course } = path
  return {
    account: undefined,
    program: program && { kind: 'program', programId: program.id },
    term: program && term && { kind: 'term', programId: program.id, termId: term.id },
    course: program && course && { kind: 'course', programId: program.id, courseId: course.id },
  }
}

/** The name of the Program, term or course a level's settings are about. */
function scopeName(level: SettingsLevel, path: SettingsPath): string | undefined {
  if (level === 'program') return path.program?.name
  if (level === 'term') return path.term?.name
  if (level === 'course') return path.course ? courseLabel(path.course) : undefined
  return undefined
}

/** Where a group of a level sits, as the breadcrumb and the search results name it. */
function placeOf(level: SettingsLevel, group: SettingsGroup, path: SettingsPath): string[] {
  if (level === 'account') return [groupTitle(group, level)]
  if (level === 'term') return [m.settings_path_term(), path.term?.name ?? '']
  return [scopeName(level, path) ?? '', groupTitle(group, level)]
}

/**
 * The groups of every level the sidebar lists, under its headings and in its order, for search:
 * the account's clusters, the Program, the term and course ("Terms & courses"), then System.
 */
function searchRuns(groups: NavLevels, path: SettingsPath): SearchRun[] {
  const account = clusterNavigation(groups.account, 'account').map((run) => ({
    cluster: run.cluster,
    heading: run.cluster ? CLUSTER_TITLES[run.cluster]() : '',
    level: 'account' as const,
    groups: run.groups,
  }))
  const terms = m.settings_nav_terms_courses()
  return [
    ...account.filter((run) => run.cluster !== 'system'),
    { heading: path.program?.name ?? '', level: 'program', groups: groups.program },
    { heading: terms, level: 'term', groups: groups.term, scopeName: path.term?.name },
    {
      heading: terms,
      level: 'course',
      groups: groups.course,
      scopeName: path.course ? courseLabel(path.course) : undefined,
    },
    ...account.filter((run) => run.cluster === 'system'),
  ]
}

export function SettingsBody({ target, page }: { target: SettingsTarget; page: Params }) {
  const { switchTo } = useSettingsDialog()
  // What was picked in the sidebar; until then the Program, term and course follow the page.
  const [picked, setPicked] = useState<PathIds | undefined>(undefined)
  const path = useSettingsPath(target, picked ?? page)
  const { level } = path
  const scopes = levelScopes(path)
  const queryClient = useQueryClient()
  const modules = useModules()
  const contributions = modules.flatMap((module) => module.settingsSections ?? [])
  // Every level the sidebar lists. Until the path is known, only the account settings show: the
  // Program, term and course ones would be those of the wrong one.
  const listedAt = (l: SettingsLevel) =>
    l === 'account' || (!path.pending && scopes[l]) ? buildNavigation(contributions, l) : []
  const groups: NavLevels = {
    account: listedAt('account'),
    program: listedAt('program'),
    term: listedAt('term'),
    course: listedAt('course'),
  }
  const hash = useLocation({ select: (location) => location.hash })
  const levelGroups = path.pending && level !== 'account' ? [] : groups[level]
  const current = resolveGroup(levelGroups, target.group, hash || undefined)

  const listed = LEVELS.filter((l) => groups[l].length > 0)

  // Search (M11 §5.2) matches an index of every level in the sidebar, built from the sections'
  // declarations: typing mounts no section and sends no request. Its sources (the custom
  // sections' rows, the namespace schemas, the pinyin dictionary) load when the box is focused.
  const [query, setQuery] = useState('')
  const [searchData, setSearchData] = useState<Promise<SearchData>>()
  const [focused, setFocused] = useState(false)
  const initials = usePinyinInitials(focused)
  const searching = searchWords(query).length > 0
  const startSearch = () => {
    setFocused(true)
    if (!searchData) setSearchData(loadSearchData(contributions, queryClient))
  }
  const runs = searchRuns(groups, path)
  // The result opened last, shown as the current one.
  const [opened, setOpened] = useState<string>()
  const searchBox = useRef<HTMLDivElement>(null)
  const pane = useRef<HTMLDivElement>(null)
  const results = useRef<HTMLDivElement>(null)
  const firstResult = () => results.current?.querySelector<HTMLElement>('[data-search-result]')
  const searchKeys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') firstResult()?.focus()
    else if (event.key === 'Enter') firstResult()?.click()
    else return
    event.preventDefault()
  }
  /** Opens the group of a result like its sidebar entry, at the row or section it names. */
  const openResult = (entry: SearchEntry) => {
    setOpened(entry.key)
    const section = entry.row ? `${entry.section}.${entry.row}` : entry.section
    const scope = scopeIdAt(entry.level, path)
    const here = kept?.level === entry.level && kept.group === entry.group && kept.scopeId === scope
    // The same target again: the URL does not change, so it is shown again from here.
    if (here && section && section === hash && pane.current) revealTarget(pane.current, section)
    else switchTo({ level: entry.level, group: entry.group, scope, section })
  }

  /** Opens a group of a level; picking another Program, term or course keeps the group. */
  const openGroup = (next: SettingsLevel, group: SettingsGroup | undefined, ids: PathIds) => {
    setPicked(ids)
    const scope =
      next === 'program'
        ? ids.programId
        : next === 'term'
          ? ids.termId
          : (ids.courseId ?? undefined)
    switchTo({ level: next, group: group ?? (next === level ? current?.id : undefined), scope })
  }

  // The course, term or Program the URL names is gone (deleted from this dialog, say): show the
  // nearest level above it and drop the stale id from the URL.
  const stale =
    target.scope !== undefined && !path.pending && scopeIdAt(target.level, path) !== target.scope
  const shownScope = scopeIdAt(level, path)
  const shownGroup = current?.id
  useEffect(() => {
    if (stale) switchTo({ level, group: shownGroup, scope: shownScope })
  }, [stale, level, shownGroup, shownScope, switchTo])

  // The pane changes to the picked group once its code and data are in (at most a moment), so a
  // group shows complete instead of titles over spinners that then push it down (M11 §5.2). Until
  // then the previous group stays; when the dialog opens, the pane is empty.
  const paneKey = `${level}:${shownScope ?? ''}`
  const wantedKey = !current ? undefined : `${paneKey}:${current.id}`
  const shown = useReadyValue<Shown | undefined>(
    wantedKey,
    current && {
      key: wantedKey ?? '',
      level,
      scope: scopes[level],
      scopeId: shownScope,
      group: current.id,
    },
    () => sectionsReady(current?.sections ?? [], scopes[level], queryClient, modules),
  )?.value
  // A group of a course, term or Program that is gone (deleted here) is not kept up.
  const kept = shown && scopeIdAt(shown.level, path) === shown.scopeId ? shown : undefined

  // Once a group shows, the code of the other groups loads in an idle moment; their data loads
  // when the group's entry is hovered or focused, like a page's on a link (M11 §5.2).
  const preloadOthers = useEffectEvent(() => {
    for (const l of LEVELS)
      for (const group of groups[l]) for (const s of group.sections) void preload(s.component)
  })
  const shownPane = shown ? `${shown.level}:${shown.scopeId ?? ''}` : undefined
  useEffect(() => (shownPane === undefined ? undefined : whenIdle(preloadOthers)), [shownPane])
  const prepare = (l: SettingsLevel, group: NavGroup) =>
    void loadSections(group.sections, scopes[l], queryClient, modules)

  // Jump to `#section` (or `#section.row`, from a search result) when the dialog opens with a
  // hash, the group changes or a result is opened.
  const shownGroupKey = kept?.key
  useEffect(() => {
    if (!hash || shownGroupKey === undefined || !pane.current) return
    return revealTarget(pane.current, hash)
  }, [hash, shownGroupKey])

  const crumbs =
    current && !(path.pending && level !== 'account') ? placeOf(level, current.id, path) : []
  const ids: PathIds = {
    programId: path.program?.id,
    termId: path.term?.id,
    courseId: path.course ? path.course.id : null,
  }

  return (
    <>
      <DialogTitle className="sr-only">{m.settings_title()}</DialogTitle>
      <DialogDescription className="sr-only">{m.settings_dialog_description()}</DialogDescription>
      <SidebarProvider
        className="h-full min-h-0 items-start"
        style={{ '--sidebar-width': '15rem' } as CSSProperties}
      >
        <Sidebar collapsible="none" className="hidden border-r md:flex">
          <SidebarHeader className="px-3 pt-3 pb-0">
            <div ref={searchBox}>
              <SearchInput
                label={m.settings_search_label()}
                value={query}
                onValueChange={setQuery}
                onFocus={startSearch}
                onKeyDown={searchKeys}
              />
            </div>
          </SidebarHeader>
          {/* The list is taller than the dialog: a scroll bar and fading edges show there is more. */}
          <SidebarContent className="overflow-hidden">
            <ScrollArea className="scroll-area-fade min-h-0 flex-1">
              {searching && searchData ? (
                <div ref={results}>
                  <Suspense fallback={null}>
                    <SearchResults
                      data={searchData}
                      runs={runs}
                      query={query}
                      initials={initials}
                      active={opened}
                      onOpen={openResult}
                      onLeave={() => searchBox.current?.querySelector('input')?.focus()}
                    />
                  </Suspense>
                </div>
              ) : (
                <SettingsNav
                  path={path}
                  groups={groups}
                  active={current ? { level, group: current.id } : undefined}
                  onOpen={openGroup}
                  onPrepare={prepare}
                />
              )}
            </ScrollArea>
          </SidebarContent>
        </Sidebar>
        <main className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
          {/* Lined up with the column of sections below, clear of the close button. */}
          <header className="flex h-16 shrink-0 items-center px-4 md:px-6">
            <div className="mx-auto flex w-full max-w-3xl min-w-0 items-center gap-3 pr-10">
              {/* The group as the pane's title, where it lives above it (like System Settings). */}
              <div className="min-w-0 max-md:hidden">
                {crumbs.length > 1 ? (
                  <p className="truncate text-xs text-muted-foreground">
                    {crumbs.slice(0, -1).join(' · ')}
                  </p>
                ) : null}
                <h2 id={PANE_TITLE_ID} className="truncate font-heading text-lg font-semibold">
                  {crumbs.at(-1)}
                </h2>
              </div>
              {/* Without the sidebar column, one select lists every group of every level. */}
              {current ? (
                <NativeSelect
                  aria-label={m.settings_title()}
                  className="md:hidden"
                  value={`${level}:${current.id}`}
                  onChange={(event) => {
                    const [l, g] = event.target.value.split(':') as [SettingsLevel, SettingsGroup]
                    openGroup(l, g, ids)
                  }}
                >
                  {listed.flatMap((l) =>
                    clusterNavigation(groups[l], l).map((run) => (
                      <NativeSelectOptGroup
                        key={`${l}:${run.cluster ?? ''}`}
                        label={
                          run.cluster
                            ? CLUSTER_TITLES[run.cluster]()
                            : l === 'term'
                              ? m.settings_path_term()
                              : (scopeName(l, path) ?? '')
                        }
                      >
                        {run.groups.map((group) => (
                          <NativeSelectOption key={group.id} value={`${l}:${group.id}`}>
                            {l === 'term' ? path.term?.name : groupTitle(group.id, l)}
                          </NativeSelectOption>
                        ))}
                      </NativeSelectOptGroup>
                    )),
                  )}
                </NativeSelect>
              ) : null}
            </div>
          </header>
          {/* Keyed by scope and group: a new one opens at its top and its forms start fresh. */}
          <ScrollArea key={kept?.key ?? ''} className="scroll-area-fade min-h-0 flex-1">
            <div ref={pane} className="flex min-h-full flex-col px-4 pb-8 md:px-6">
              {kept ? (
                <div className="mx-auto w-full max-w-3xl">
                  <SettingsSections level={kept.level} scope={kept.scope} group={kept.group} />
                </div>
              ) : current || path.pending ? null : (
                <Empty>
                  <EmptyHeader>
                    <EmptyTitle>{m.settings_empty()}</EmptyTitle>
                  </EmptyHeader>
                </Empty>
              )}
            </div>
          </ScrollArea>
        </main>
      </SidebarProvider>
    </>
  )
}
