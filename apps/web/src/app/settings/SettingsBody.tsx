import { useQueryClient } from '@tanstack/react-query'
import { useLocation } from '@tanstack/react-router'
import { Search, SearchX, X } from 'lucide-react'
import { type CSSProperties, useDeferredValue, useEffect, useEffectEvent, useState } from 'react'
import { clearOnEscape, clearSearch } from '@/lib/search-input'
import { whenIdle } from '@/lib/when-settled'
import { courseLabel } from '@/modules/academics/color'
import { m } from '@/paraglide/messages'
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/ui/breadcrumb'
import { Button } from '@/ui/button'
import { DialogDescription, DialogTitle } from '@/ui/dialog'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/ui/empty'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/ui/input-group'
import { NativeSelect, NativeSelectOptGroup, NativeSelectOption } from '@/ui/native-select'
import { ScrollArea } from '@/ui/scroll-area'
import { Sidebar, SidebarContent, SidebarHeader, SidebarProvider } from '@/ui/sidebar'
import { Spinner } from '@/ui/spinner'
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
import { searchWords, useSectionSearch } from './search'
import { type NavLevels, SettingsNav } from './SettingsNav'
import { SectionFrame, SettingsSections } from './SettingsSections'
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

  // Search (M11 §5.2) covers every level in the sidebar: their sections are all rendered, and
  // the rows without the words hidden.
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query)
  const searchWanted = searchWords(deferredQuery).length > 0
  const listed = LEVELS.filter((l) => groups[l].length > 0)
  const searchKey = listed.map((l) => `${l}:${scopeIdAt(l, path) ?? ''}`).join('|')
  const loadAll = (wait: typeof loadSections) =>
    Promise.all(
      listed.map((l) =>
        wait(
          groups[l].flatMap((group) => group.sections),
          scopes[l],
          queryClient,
          modules,
        ),
      ),
    ).then(() => undefined)
  // Search reads the rendered text, so it waits for the sections' code and data, but like a group
  // switch for at most READY_TIMEOUT_MS: a section that reads an external service (models, Canvas
  // courses) may take far longer, and its results are matched again when it fills in. Focusing the
  // field starts the loading before the first letter.
  const searchReady = useReadyValue(searchWanted ? searchKey : undefined, undefined, () =>
    loadAll(sectionsReady),
  )
  const searching = searchWanted && searchReady?.key === searchKey
  const searchLoading = searchWanted && !searching
  const { ref: searchRef, matched } = useSectionSearch(searching ? deferredQuery : '')
  const isHit = (l: SettingsLevel, section: { id: string }) =>
    searching && matched?.has(`${l}:${section.id}`) === true

  /** Opens a group of a level; picking another Program, term or course keeps the group. */
  const openGroup = (next: SettingsLevel, group: SettingsGroup | undefined, ids: PathIds) => {
    setPicked(ids)
    setQuery('')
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

  // Jump to `#section` when the dialog opens with a hash or the group changes.
  const shownGroupKey = kept?.key
  useEffect(() => {
    if (hash && shownGroupKey !== undefined) document.getElementById(hash)?.scrollIntoView()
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
            <InputGroup>
              <InputGroupInput
                type="search"
                aria-label={m.settings_search_label()}
                placeholder={m.settings_search_label()}
                value={query}
                onFocus={() => void loadAll(loadSections)}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={clearOnEscape(query, () => setQuery(''))}
              />
              <InputGroupAddon>
                <Search aria-hidden />
              </InputGroupAddon>
              <InputGroupAddon align="inline-end">
                {query ? (
                  <InputGroupButton
                    size="icon-xs"
                    aria-label={m.common_search_clear()}
                    onClick={(event) => clearSearch(event, () => setQuery(''))}
                  >
                    <X aria-hidden />
                  </InputGroupButton>
                ) : null}
              </InputGroupAddon>
            </InputGroup>
          </SidebarHeader>
          {/* The list is taller than the dialog: a scroll bar and fading edges show there is more. */}
          <SidebarContent className="overflow-hidden">
            <ScrollArea className="scroll-area-fade min-h-0 flex-1">
              <SettingsNav
                path={path}
                groups={groups}
                active={searching || !current ? undefined : { level, group: current.id }}
                onOpen={openGroup}
                onPrepare={prepare}
              />
            </ScrollArea>
          </SidebarContent>
        </Sidebar>
        <main className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
          {/* Lined up with the column of sections below, clear of the close button. */}
          <header className="flex h-14 shrink-0 items-center px-4 md:px-6">
            <div className="mx-auto flex w-full max-w-3xl min-w-0 items-center gap-3 pr-10">
              <Breadcrumb className="min-w-0 max-md:hidden">
                <BreadcrumbList className="flex-nowrap">
                  {searching ? (
                    <BreadcrumbItem>
                      <BreadcrumbPage className="font-medium">
                        {m.settings_search_results()}
                      </BreadcrumbPage>
                    </BreadcrumbItem>
                  ) : (
                    crumbs.map((crumb, index) => (
                      <BreadcrumbItem key={index} className="min-w-0">
                        {index > 0 ? <BreadcrumbSeparator /> : null}
                        {index === crumbs.length - 1 ? (
                          <BreadcrumbPage className="truncate font-medium">{crumb}</BreadcrumbPage>
                        ) : (
                          <span className="truncate">{crumb}</span>
                        )}
                      </BreadcrumbItem>
                    ))
                  )}
                </BreadcrumbList>
              </Breadcrumb>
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
          <ScrollArea
            key={searchWanted ? `${searchKey}:?` : (kept?.key ?? '')}
            className="scroll-area-fade min-h-0 flex-1"
          >
            <div className="flex min-h-full flex-col px-4 pb-8 md:px-6">
              {searchLoading ? (
                <Empty>
                  <Spinner />
                </Empty>
              ) : searching ? (
                <>
                  {matched?.size === 0 ? (
                    <Empty>
                      <EmptyHeader>
                        <EmptyMedia variant="icon">
                          <SearchX />
                        </EmptyMedia>
                        <EmptyTitle>{m.settings_search_empty_title()}</EmptyTitle>
                        <EmptyDescription>{m.settings_search_empty_description()}</EmptyDescription>
                      </EmptyHeader>
                      <EmptyContent>
                        <Button variant="outline" onClick={() => setQuery('')}>
                          {m.settings_search_clear()}
                        </Button>
                      </EmptyContent>
                    </Empty>
                  ) : null}
                  <div ref={searchRef} className="mx-auto w-full max-w-3xl space-y-10">
                    {listed.flatMap((l) =>
                      groups[l].map((group) => (
                        <div
                          key={`${l}:${group.id}`}
                          hidden={!group.sections.some((s) => isHit(l, s))}
                          className="space-y-6"
                        >
                          <p className="text-xs font-medium text-muted-foreground">
                            {placeOf(l, group.id, path).join(' · ')}
                          </p>
                          {group.sections.map((section) => (
                            <SectionFrame
                              key={section.id}
                              section={section}
                              scope={scopes[l]}
                              searchKey={`${l}:${section.id}`}
                              hidden={!isHit(l, section)}
                            />
                          ))}
                        </div>
                      )),
                    )}
                  </div>
                </>
              ) : kept ? (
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
