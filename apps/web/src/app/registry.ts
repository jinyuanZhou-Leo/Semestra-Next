import type { PluginCatalog } from '@semestra/api-client'
import { pluginsCatalogListOptions } from '@semestra/api-client/react-query'
import { type QueryClient, skipToken, useQueries, useQuery } from '@tanstack/react-query'
import {
  type ComponentType,
  createContext,
  createElement,
  type ReactNode,
  use,
  useContext,
  useMemo,
} from 'react'
import { isPhone, onPhone, usePhone } from './device'
import { loadCardSettings } from './board/settings'
import { localQueryData } from './kept-queries'
import { atMost, shortDeadline } from '@/lib/short-wait'
import academics from '@/modules/academics/manifest'
import ai from '@/modules/ai/manifest'
import assistant from '@/modules/assistant/manifest'
import auth from '@/modules/auth/manifest'
import { AuthContext } from '@/modules/auth/useAuth'
import desktop from '@/modules/desktop/manifest'
import files from '@/modules/files/manifest'
import grading from '@/modules/grading/manifest'
import imports from '@/modules/imports/manifest'
import lms from '@/modules/lms/manifest'
import notifications from '@/modules/notifications/manifest'
import canvasTab from '@/modules/plugin-canvas-tab/manifest'
import counter from '@/modules/plugin-counter/manifest'
import habitStreak from '@/modules/plugin-habit-streak/manifest'
import pomodoro from '@/modules/plugin-pomodoro/manifest'
import stickyNote from '@/modules/plugin-sticky-note/manifest'
import worldClock from '@/modules/plugin-world-clock/manifest'
import plugins from '@/modules/plugins/manifest'
import portability from '@/modules/portability/manifest'
import schedule from '@/modules/schedule/manifest'
import settings from '@/modules/settings/manifest'
import tasks from '@/modules/tasks/manifest'
import type {
  FileDropContribution,
  KeptQueries,
  BoardKind,
  CalendarSourceContribution,
  CardContribution,
  ModuleManifest,
  PageContribution,
  Scope,
  SettingsLevel,
  SettingsSectionContribution,
  StatusItemContribution,
} from './extensions'
import { pageComponent, preload } from './extensions'
import { Board } from './board/on-demand'
import { boardOptions, boardRef } from './board/queries'
import { navOptions } from './host/nav-options'

/**
 * Every frontend module's manifest (M00 §4.4). Add new modules here, in no particular order.
 * `modules/_template` is a starting point to copy and is deliberately not listed.
 */
export const builtInModules: readonly ModuleManifest[] = [
  auth,
  settings,
  academics,
  grading,
  ai,
  assistant,
  notifications,
  plugins,
  schedule,
  files,
  imports,
  tasks,
  lms,
  portability,
  desktop,
  habitStreak,
  pomodoro,
  stickyNote,
  counter,
  worldClock,
  canvasTab,
]

/** The page contributions shown at `pageId` in `scope`; none on a phone, which loads its own. */
function pagesAt(scope: Scope, pageId: string, modules: readonly ModuleManifest[]) {
  return modules
    .flatMap((module) => module.pages ?? [])
    .filter((page) => page.id === pageId && page.scopes.includes(scope.kind))
}

/**
 * Starts a page's data, from its route's `beforeLoad` (not awaited): the scope's navigation, the
 * page's own data (`PageContribution.prefetch`) and, on a navigation, the data of the cards on
 * its board (`CardContribution.prefetch`). Not from the loader: a navigation to a link whose
 * hover preload is still loading takes that preload's loader as its own (TanStack Router shares
 * a running loader between preload and navigation), so a loader would only ever see the hover's
 * `preload: true` and leave out what a navigation starts. Every navigation and every preload run
 * their own `beforeLoad` with their own `preload` flag. A phone shows its own page, which has no
 * prefetch (M17).
 */
export function prefetchPage(
  scope: Scope,
  pageId: string,
  queryClient: QueryClient,
  {
    preload: hovered = false,
    modules = installedModules(queryClient),
    search,
  }: {
    /** From the route's context: a hovered link rather than a navigation. */
    preload?: boolean
    modules?: readonly ModuleManifest[]
    /**
     * The address's search params, passed on to the page's prefetch. `beforeLoad` skips a
     * change of only the page's search (`cause === 'stay'`), so this serves an address opened
     * directly (`?file=`, `?task=`); in the app the opener preloads on hover instead.
     */
    search?: Record<string, unknown>
  } = {},
): void {
  // The scope's page tabs (or the Program's sidebar) render with the page. Only when not cached:
  // this runs on every hover, and the Program's sidebar stays mounted, kept fresh by realtime
  // events.
  queryClient.ensureQueryData(navOptions(scope.kind)).catch(() => undefined)
  if (isPhone()) return
  for (const page of pagesAt(scope, pageId, modules)) {
    page.prefetch?.(scope, queryClient, { preload: hovered, modules, search })
    if (page.board && !hovered) {
      const ref = boardRef(scope, page.board)
      queryClient
        .ensureQueryData(boardOptions(ref))
        .then((board) => {
          const shown = new Set(board.cards.map((card) => card.card_id))
          for (const card of modules.flatMap((module) => module.cards ?? [])) {
            if (shown.has(card.id) && card.scopes.includes(ref.scope_type))
              card.prefetch?.(scope, queryClient, { modules })
          }
        })
        .catch(() => undefined) // the board shows the error itself once it renders
    }
  }
}

/**
 * Loads a page's code before it renders, from its route's loader (which also runs when a link to
 * the page is hovered); see `preloadable`. The router waits for it, so the previous page stays on
 * screen instead of a blank one. The page's data starts in `beforeLoad` (`prefetchPage`). A board
 * page loads the board's code, the saved layout, then the code of the cards in it; it waits for them
 * when the layout is known by the time the page's code is (kept from the last visit, or cached),
 * so a page shown from kept reads appears whole instead of with card skeletons (which React keeps
 * on screen for at least 300 ms); a layout still loading does not hold up the switch, nor do cards
 * slower than `SHORT_WAIT_MS` (a card still loading shows its own skeleton).
 * Only installed modules count, so cards of plugins the account has not installed stay out.
 */
export function preloadPage(
  scope: Scope,
  pageId: string,
  queryClient: QueryClient,
  { modules = installedModules(queryClient) }: { modules?: readonly ModuleManifest[] } = {},
): Promise<void> {
  const parts: unknown[] = []
  const boards: BoardPreload[] = []
  for (const page of pagesAt(scope, pageId, modules)) {
    // A phone shows a page's phone version, or nothing to load (M17).
    if (isPhone()) {
      if (onPhone(page, scope)) parts.push(page.mobile?.component)
      continue
    }
    if (page.board) {
      parts.push(Board)
      boards.push(preloadBoardCards(scope, page.board, queryClient, modules))
    } else parts.push(pageComponent(page, scope.kind))
  }
  // A Program address that is a route of its own on the desktop, on a phone (M17 `mobileTabs`).
  if (isPhone() && scope.kind === 'program') {
    for (const module of modules) {
      for (const tab of module.mobileTabs ?? []) if (tab.id === pageId) parts.push(tab.component)
    }
  }
  const code = Promise.all(parts.map(preload))
  // One cap for the layout and the cards after it.
  const until = shortDeadline()
  const known = Promise.race([
    Promise.all(boards.map((board) => board.layout)).then(() => true),
    // Reading a kept copy can take longer than loading the code: it is waited for.
    code
      .then(() => atMost(Promise.all(boards.map((board) => board.local)), [undefined], until))
      .then((layouts) => layouts.every((layout) => layout !== undefined)),
  ])
  return Promise.all([
    code,
    known.then((wait) =>
      wait ? atMost(Promise.all(boards.map((board) => board.cards)), undefined, until) : undefined,
    ),
  ]).then(until.cancel, (error: unknown) => {
    until.cancel()
    throw error
  })
}

/**
 * The `beforeLoad` half of a Program address that is a route of its own (`/p/<program>/<id>`,
 * e.g. "Terms & courses"), like `prefetchPage`: `prefetch` is the desktop page's, with the same
 * signature as `PageContribution.prefetch`. A phone shows the module's `mobileTabs` entry, which
 * has no prefetch (M17), so it starts only the Program's navigation.
 */
export function prefetchProgramRoute(
  programId: string,
  id: string,
  queryClient: QueryClient,
  options: { preload?: boolean; prefetch?: PageContribution['prefetch'] } = {},
  modules = installedModules(queryClient),
): void {
  const scope: Scope = { kind: 'program', programId }
  if (isPhone()) {
    queryClient.ensureQueryData(navOptions(scope.kind)).catch(() => undefined)
    return
  }
  options.prefetch?.(scope, queryClient, { preload: options.preload ?? false, modules })
}

/**
 * The loader of a Program address that is a route of its own: its `desktop` component on a
 * computer, the module's `mobileTabs` entry on a phone (M17), so neither shows a placeholder
 * first and a phone does not download the desktop page. Its data: `prefetchProgramRoute`.
 */
export function preloadProgramRoute(
  programId: string,
  id: string,
  desktop: unknown,
  queryClient: QueryClient,
  modules = installedModules(queryClient),
): Promise<void> {
  if (isPhone()) return preloadPage({ kind: 'program', programId }, id, queryClient, { modules })
  return preload(desktop)
}

/**
 * A board's layout once it has loaded, the kept copy of it (undefined: there is none), and its
 * cards' code (all settle, never reject).
 */
type BoardPreload = {
  layout: Promise<unknown>
  local: Promise<unknown>
  cards: Promise<unknown>
}

function preloadBoardCards(
  scope: Scope,
  board: 'scope' | 'today',
  queryClient: QueryClient,
  modules: readonly ModuleManifest[],
): BoardPreload {
  const ref = boardRef(scope, board)
  const layout = queryClient.ensureQueryData(boardOptions(ref))
  const local = localQueryData(queryClient, boardOptions(ref))
  const cards = layout.then((loaded) => {
    const shown = new Set(loaded.cards.map((card) => card.card_id))
    const loads: Promise<unknown>[] = []
    for (const module of modules) {
      for (const card of module.cards ?? []) {
        if (!shown.has(card.id) || !card.scopes.includes(ref.scope_type)) continue
        loads.push(
          preload(card.component),
          loadCardSettings(card).catch(() => undefined),
        )
      }
    }
    return Promise.all(loads)
  })
  // The board shows the error itself once it renders.
  return { layout: layout.catch(() => undefined), local, cards: cards.catch(() => undefined) }
}

/**
 * Core modules and the plugins this account installed, from the cached plugin catalog (which
 * the signed-in layout prefetches). Until it has loaded, only core modules.
 */
export function installedModules(
  queryClient: QueryClient,
  modules: readonly ModuleManifest[] = builtInModules,
): readonly ModuleManifest[] {
  const catalog = queryClient.getQueryData(pluginsCatalogListOptions().queryKey)
  const installed = catalog ? installedIds(catalog) : NONE
  return modules.filter((m) => m.kind === 'core' || installed.has(m.id))
}

/** Tests provide their own list: `<ModuleRegistry value={[manifest]}>`. */
export const ModuleRegistry = createContext<readonly ModuleManifest[]>(builtInModules)

/** Every module the app ships, installed or not (the plugin catalog). */
export function useAllModules(): readonly ModuleManifest[] {
  return useContext(ModuleRegistry)
}

function installedIds(catalog: PluginCatalog): ReadonlySet<string> {
  return new Set(catalog.items.filter((p) => p.installed).map((p) => p.id))
}

const NONE: ReadonlySet<string> = new Set()

/** Ids of the installed plugins; null means "do not filter" (tests, or the catalog failed). */
const InstalledPlugins = createContext<ReadonlySet<string> | null>(null)
/** False while the catalog is loading, when installed plugins are not known yet. */
const InstalledPluginsReady = createContext(true)

/**
 * Loads which plugins this account installed (M10 §1), for everything below it. Plugins stay
 * hidden until the catalog has loaded; if it cannot load they all show, since the backend still
 * refuses a plugin's capabilities while it is not installed.
 */
export function InstalledPluginsProvider({ children }: { children: ReactNode }) {
  const hasPlugins = useAllModules().some((m) => m.kind === 'plugin')
  const { data, isError } = useQuery({
    ...pluginsCatalogListOptions(),
    enabled: hasPlugins,
    select: installedIds,
  })
  const value = !hasPlugins || isError ? null : (data ?? NONE)
  const ready = !hasPlugins || isError || data !== undefined
  return createElement(
    InstalledPluginsReady.Provider,
    { value: ready },
    createElement(InstalledPlugins.Provider, { value }, children),
  )
}

/**
 * Whether the installed plugins are known. Until then their cards and pages are missing, so
 * anything that saves a whole list (a board layout) must wait for it.
 */
export function useInstalledPluginsReady(): boolean {
  return useContext(InstalledPluginsReady)
}

/** The modules in use: core modules, and the plugins this account installed. */
export function useModules(): readonly ModuleManifest[] {
  const all = useAllModules()
  const installed = useContext(InstalledPlugins)
  return useMemo(
    () => (installed ? all.filter((m) => m.kind === 'core' || installed.has(m.id)) : all),
    [all, installed],
  )
}

function byOrder<T extends { order: number }>(a: T, b: T) {
  return a.order - b.order
}

export type PageStatus = 'available' | 'pending' | 'unavailable'

/**
 * Every page of a scope with whether it is available there. Pages with an `availabilityQuery`
 * are `pending` until it has loaded, and unavailable if it fails.
 */
export function usePageStatuses(
  scope: Scope | undefined,
): { page: PageContribution; status: PageStatus }[] {
  const modules = useModules()
  // No scope (a term that is not known yet) has no pages, and so asks nothing.
  const pages = scope
    ? modules
        .flatMap((m) => m.pages ?? [])
        .filter((p) => p.scopes.includes(scope.kind))
        .sort(byOrder)
    : []
  const queries = pages.map((p) => (scope ? p.availabilityQuery?.(scope) : undefined) ?? null)
  const results = useQueries({
    queries: queries.map(
      (query, i) => query ?? { queryKey: ['host.page', pages[i]!.id], queryFn: skipToken },
    ),
  })
  return pages.map((page, i) => {
    const result = results[i]!
    if (queries[i] && result.isPending) return { page, status: 'pending' }
    if (queries[i] && result.isError) return { page, status: 'unavailable' }
    const ok = (scope && page.isAvailable?.(scope, queries[i] ? result.data : undefined)) ?? true
    return { page, status: ok ? 'available' : 'unavailable' }
  })
}

/**
 * The reads that decide which of a scope's pages show (`availabilityQuery`), for a loader to
 * start with the page around them: `usePageStatuses` leaves a page out until its read is in.
 */
export function availabilityQueries(scope: Scope, modules: readonly ModuleManifest[]) {
  return modules
    .flatMap((m) => m.pages ?? [])
    .filter((p) => p.scopes.includes(scope.kind))
    .flatMap((p) => p.availabilityQuery?.(scope) ?? [])
}

export function usePages(scope: Scope | undefined): PageContribution[] {
  return usePageStatuses(scope)
    .filter((p) => p.status === 'available')
    .map((p) => p.page)
}

export function useCards(board: BoardKind): CardContribution[] {
  return useModules()
    .flatMap((m) => m.cards ?? [])
    .filter((c) => c.scopes.includes(board))
}

export function useCalendarSources(): CalendarSourceContribution[] {
  return useModules().flatMap((m) => m.calendarSources ?? [])
}

/** The settings sections of every level that are there for this account (`shown`). */
export function useAllSettingsSections(): SettingsSectionContribution[] {
  const user = use(AuthContext)?.user
  return useModules()
    .flatMap((m) => m.settingsSections ?? [])
    .filter((s) => !s.shown || (user !== undefined && s.shown(user)))
}

export function useSettingsSections(level: SettingsLevel): SettingsSectionContribution[] {
  return useAllSettingsSections()
    .filter((s) => s.level === level)
    .sort(byOrder)
}

export function useStatusItems(): StatusItemContribution[] {
  return useModules()
    .flatMap((m) => m.statusItems ?? [])
    .sort(byOrder)
}

export function useOverlays(): ComponentType[] {
  const phone = usePhone()
  return useModules()
    .flatMap((m) => m.overlays ?? [])
    .map((overlay) => ('desktop' in overlay ? (phone ? overlay.phone : overlay.desktop) : overlay))
}

/** What files dropped on a scope's page start (`fileDrops`), in registry order. */
export function useFileDrops(scope: Scope, pageId: string): FileDropContribution[] {
  const page = `${scope.kind}/${pageId}`
  return useModules().flatMap((m) => (m.fileDrops ?? []).filter((d) => d.pages.includes(page)))
}

/** All contributions to an extension point another module defined, e.g. `'academics.courseColumns'`. */
export function useExtensions<T>(point: string): T[] {
  return useModules().flatMap((m) => (m.extensions?.[point] ?? []) as readonly T[])
}

/** Every module's reads kept in the browser between visits (`app/kept-queries.ts`). */
export function keptQueries(modules: readonly ModuleManifest[] = builtInModules): KeptQueries[] {
  return modules.flatMap((m) => (m.keptQueries ? [m.keptQueries] : []))
}

/** UI state the host itself keeps (sidebar, status bar, command palette). */
const HOST_UI_PREF_PREFIXES = ['layout.', 'commands.']

/** What the signed-in layout prefetches: the host's prefixes and every module's own. */
export function uiPrefPrefixes(modules: readonly ModuleManifest[] = builtInModules): string[] {
  return [...new Set([...HOST_UI_PREF_PREFIXES, ...modules.flatMap((m) => m.uiPrefPrefixes ?? [])])]
}
