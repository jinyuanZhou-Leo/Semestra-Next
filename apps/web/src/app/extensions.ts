import type { JobOut, Occurrence, UserOut } from '@semestra/api-client'
import type * as sdk from '@semestra/api-client'
import type { QueryClient, UseQueryOptions } from '@tanstack/react-query'
import { lazyRouteComponent } from '@tanstack/react-router'
import type { LucideIcon } from 'lucide-react'
import { type ComponentType, createElement, lazy, type ReactNode, useState } from 'react'
import type { ZodType } from 'zod'

/**
 * Extension contract shared by modules and plugins (M00 §4.4). Every frontend module exports
 * `defineModule({...})` from `modules/<id>/manifest.ts` and is listed in `app/registry.ts`.
 */

/** Paraglide message function, e.g. `m.grading_name`. */
export type Message = () => string

export type ScopeKind = 'program' | 'term' | 'course'

/**
 * Where a card can go: the overview of a Program, term or course, or a Program's Today page
 * (`today`, M04). On the Today board a card gets the Program's scope.
 */
export type BoardKind = ScopeKind | 'today'

export type Scope =
  | { kind: 'program'; programId: string }
  | { kind: 'term'; programId: string; termId: string }
  | { kind: 'course'; programId: string; courseId: string }

/** A component, or one whose code loads on demand (`preloadable`). */
type Lazy<P> = ComponentType<P>

/** `preload` starts loading the code (or resolves at once once it is there; see `preloadable`). */
export type Preloadable<P> = ComponentType<P> & { preload?: () => Promise<void> }

/**
 * A component whose code loads on demand, can start loading before it renders, and once loaded
 * renders at once. A plain `React.lazy` suspends on its first render even when its code is
 * already there, and React then keeps the fallback up for at least 300 ms: a blank flash on every
 * first page switch or settings group. Pages, cards and settings sections use this; the router
 * and the settings dialog call `preload` before they show them (see `preloadPage`).
 *
 * Built on TanStack Router's `lazyRouteComponent`, which is not tied to routes: a chunk missing
 * after a deploy reloads the page once. A load that failed while nothing rendered it (a preload on
 * hover) is tried again by the first render. A render that waited for a load that then failed
 * throws its error (to `OnDemand` or `PluginBoundary`), and keeps throwing it until something tries
 * again: the next preload (a hover, the next navigation) or an error boundary's retry
 * (`retryFailedLoads`); retrying on every render would loop, since React renders a failed tree once
 * more before it shows the boundary. The router's component is rendered only once its code is there: alone it
 * suspends with `use()` only while loading, so the render that resumes calls no `use()`, which
 * React reports as a misuse ("called use() to suspend in a previous render but did not call use()
 * when it finished").
 *
 * The wait is a `React.lazy` over the current load, not `use()`: inside a synchronous `act()` (a
 * click in tests) React keeps a render that suspended in `use()` in act's queue, which the act
 * drops as it ends, so the render is never resumed; one that suspended in a lazy component is
 * (`extensions.test.tsx`). Once the code is there a new mount renders the component itself; one
 * that mounted through the lazy keeps rendering it (the lazy renders the component).
 */
export function preloadable<P>(load: () => Promise<{ default: ComponentType<P> }>): Preloadable<P> {
  type Tracked = Promise<void> & { status?: 'fulfilled' }
  let loading: Tracked | undefined
  // Renders `Inner` once `loading` has settled; a new one for each load.
  let waiting: ComponentType<P & object> | undefined
  // The router's load never rejects (it keeps the error for its component), so failures are
  // noted on the way in.
  let failed = false
  // Whether a render has waited for (or shown) the current load.
  let rendered = false
  const forget = () => {
    if (failed) loading = undefined
  }
  const Inner = lazyRouteComponent(() =>
    load().catch((error: unknown) => {
      failed = true
      failedLoads.add(forget)
      // Marked, so a boundary can tell it from an error of the component's own (`isLoadFailure`).
      const failure = error instanceof Object ? error : new Error(String(error))
      loadFailures.add(failure)
      throw failure
    }),
  ) as unknown as ComponentType<P & object> & { preload?: () => Promise<void> }
  const begin = (): Tracked => {
    if (!loading) {
      failed = false
      rendered = false
      // Settled either way: a failure is the router component's to show (and to reload for).
      // Marked in the same step, so code awaiting the preload renders without suspending.
      const settle = () => {
        promise.status = 'fulfilled'
      }
      const promise: Tracked = (Inner.preload?.() ?? Promise.resolve()).then(settle, settle)
      loading = promise
      waiting = lazy(() => promise.then(() => ({ default: Inner })))
    }
    return loading
  }
  // What a new mount renders: `Inner` if the code is there, else the lazy, loading it.
  const pick = () => {
    // A preload that failed before anything rendered it: this render is the first to want it.
    if (!rendered) forget()
    const ready = begin().status === 'fulfilled'
    rendered = true
    return (ready ? Inner : waiting!) as ComponentType<P & object>
  }
  function Preloaded(props: P & object) {
    // Chosen once for each mount: a render that waited can be the one React commits, and changing
    // to `Inner` at the parent's next render would then remount it, losing what was typed in it
    // and the focus.
    return createElement(useState(pick)[0], props)
  }
  const component = Preloaded as unknown as Preloadable<P>
  // A failed load is tried again by the next preload (a hover, the next navigation).
  component.preload = () => {
    forget()
    return begin()
  }
  return component
}

/** Forgets the failure of every `preloadable` whose last load failed. */
const failedLoads = new Set<() => void>()

/** The errors `preloadable` loads failed with: what `isLoadFailure` knows them by. */
const loadFailures = new WeakSet<object>()

/**
 * Whether `error` is a `preloadable` whose code could not be loaded (offline, a flaky network),
 * not an error the loaded component threw: `OnDemand` handles the first and passes on the rest.
 */
export function isLoadFailure(error: unknown): boolean {
  return error instanceof Object && loadFailures.has(error)
}

/**
 * Lets the code that failed to load be loaded again: by the next render or preload of each
 * component. An error boundary calls it as it retries or gives up (a render alone shows the same
 * error again: retrying on render would loop, since React renders a failed tree once more before
 * it shows the boundary).
 */
export function retryFailedLoads() {
  const failures = [...failedLoads]
  failedLoads.clear()
  for (const forget of failures) forget()
}

/** `preloadable` for a component a file exports by name: `preloadableNamed(() => import('./Dialog'), 'Dialog')`. */
/** The names of a module's function components: `preloadableNamed` accepts no other export. */
type ComponentExports<M> = {
  [K in keyof M]: M[K] extends (props: never) => ReactNode ? K : never
}[keyof M]

export function preloadableNamed<M, K extends ComponentExports<M>>(
  load: () => Promise<M>,
  name: K,
): M[K] extends (props: infer P) => ReactNode ? Preloadable<P> : never {
  return preloadable<unknown>(() =>
    load().then((module) => ({ default: module[name] as ComponentType<unknown> })),
  ) as never
}

/** Starts loading `component` if it is `preloadable`; resolves when it has loaded or failed. */
export function preload(component: unknown): Promise<void> {
  const load = (component as Partial<Preloadable<unknown>> | undefined)?.preload
  return load ? load().catch(() => undefined) : Promise.resolve()
}

/**
 * Starts loading the `preloadable` components the modules contribute to extension point `point`
 * (any field of a contribution); resolves when they have loaded or failed. The page, card or
 * form that shows the point calls it before it renders them, as `preloadPage` does for pages.
 */
export function preloadExtensions(
  modules: readonly ModuleManifest[],
  point: string,
): Promise<void> {
  const contributions = modules.flatMap((module) => module.extensions?.[point] ?? [])
  return Promise.all(
    contributions.flatMap((c) => (c && typeof c === 'object' ? Object.values(c).map(preload) : [])),
  ).then(() => undefined)
}

export type PageProps = { scope: Scope }

/**
 * What a page shows: a component of its own, or a card board (M10 §5.2) that the host renders,
 * with no component to write.
 */
type PageContent =
  | {
      /**
       * The page, or one component per scope when the scopes' pages share little code (a term's
       * grades and a course's gradebook), so a scope's page downloads only its own: then every
       * scope in `scopes` needs one (`registry.test.ts` checks built-in modules). Read it with
       * `pageComponent`.
       */
      component: Lazy<PageProps> | Partial<Record<ScopeKind, Lazy<PageProps>>>
      board?: undefined
    }
  | {
      /**
       * The page is the scope's own board (`scope`) or the Program's Today board (`today`, M04
       * §5.1); its cards load with it.
       */
      board: 'scope' | 'today'
      component?: undefined
    }

export type PageContribution = PageContent & {
  /** Unique within its scopes; the `$page` URL segment. */
  id: string
  scopes: readonly ScopeKind[]
  title: Message
  icon: LucideIcon
  /** A line for the page header under the title (Program pages; term and course pages keep their own). */
  headerSubtitle?: ComponentType<PageProps>
  /**
   * The page on phones (M17), for Program and course pages: its own component, written for a
   * narrow screen, in place of `component`. A Program page with `tab` is a tab of the phone's tab
   * bar, by `order`. A course page's phone version is one of the course's segments, in `order`.
   * `scopes` limits it to some of the page's scopes. Pages without it ask for a computer on phones.
   */
  mobile?: {
    component: Lazy<PageProps>
    scopes?: readonly ScopeKind[]
    tab?: { order: number }
  }
  /**
   * Starts the page's main data along with its code, from the route (`prefetchPage`, also on
   * hover), so the page's own queries find it in the cache instead of waiting for the page to
   * mount. Use
   * `queryClient.prefetchQuery` (it never throws): the page still loads and reports its data.
   * `preload` is true for a hovered link, which may never be followed: keep that part cheap.
   * `modules` are the modules in use (core and installed plugins), for data that depends on what
   * other modules contribute (the calendar's sources).
   */
  prefetch?: (
    scope: Scope,
    queryClient: QueryClient,
    options: {
      preload: boolean
      modules: readonly ModuleManifest[]
      /**
       * The search params of the address being opened, for pages that keep their place there.
       * Only for an address opened directly: `beforeLoad` skips a change of just the search
       * in the app (`cause === 'stay'`).
       */
      search?: Record<string, unknown>
    },
  ) => void
  order: number
  /** `data` is what `availabilityQuery` loaded (undefined without one). */
  isAvailable?: (scope: Scope, data: unknown) => boolean
  /**
   * Data `isAvailable` needs beyond the scope, e.g. a course's LMS link (M16). It goes through
   * the query cache, so a page that loads the same data anyway shares the request; the page is
   * left out until it has loaded. null: nothing to load for this scope.
   */
  // oxlint-disable-next-line no-explicit-any
  availabilityQuery?: (scope: Scope) => UseQueryOptions<any, any, any, any> | null
  /**
   * How many things on the page wait to be looked at (unread announcements), shown after its
   * name on the scope's tabs and not in the sidebar; nothing at zero. `query` goes through the
   * cache like `availabilityQuery`; null: nothing to count for this scope.
   */
  unread?: {
    // oxlint-disable-next-line no-explicit-any
    query: (scope: Scope) => UseQueryOptions<any, any, any, any> | null
    count: (scope: Scope, data: unknown) => number
  }
}

/**
 * The component of `page` in a scope of kind `scope`; none for a board page (the host renders
 * the board). One per scope is a plain object; a component made by `memo()` or `forwardRef()` is
 * an object too, told apart by its `$$typeof`.
 */
export function pageComponent(
  page: PageContribution,
  scope: ScopeKind,
): Lazy<PageProps> | undefined {
  const { component } = page
  if (component === undefined) return undefined
  if (typeof component === 'object' && !('$$typeof' in component)) return component[scope]
  return component as Lazy<PageProps>
}

/** s = 1×1, m = 2×1, l = 2×2, xl = 4×2 on a 4-column grid. */
export type CardSize = 's' | 'm' | 'l' | 'xl'

export type CardProps<Settings = unknown> = {
  scope: Scope
  instanceId: string
  size: CardSize
  settings: Settings
  /**
   * Set when "Add card" draws the card before it exists: show it as a newly added one, without
   * reading or saving data of its own (its instance has none yet).
   */
  preview?: true
}

export type CardContribution = {
  id: string
  scopes: readonly BoardKind[]
  title: Message
  icon: LucideIcon
  sizes: readonly CardSize[]
  defaultSize: CardSize
  // Each card declares its own settings type; the host only passes what `settings.schema` parses.
  // oxlint-disable-next-line no-explicit-any
  component: Lazy<CardProps<any>>
  /**
   * Per-instance settings, edited from the card's gear button (see `CardSettings`). Loaded on
   * demand like the card's code, usually `() => import('./schema')` with the spec as the file's
   * default export, so schemas (and zod) stay out of the first load.
   */
  settings?: () => Promise<{ default: CardSettings }>
  multiple: boolean
  /**
   * Starts the card's main data along with its code when a page shows the board it is on, so it
   * does not wait for the card to mount (like `PageContribution.prefetch`, but not for a hovered
   * link). Only data that does not depend on the card's settings. `scope` is the page's (the
   * Program's for Today); `modules` are the modules in use. Every card
   * declares it (the type requires it): `null` says there is nothing to start (it reads nothing,
   * or only per-instance data such as its own settings).
   */
  prefetch:
    | ((
        scope: Scope,
        queryClient: QueryClient,
        options: { modules: readonly ModuleManifest[] },
      ) => void)
    | null
  /**
   * A small (S, 1×1) card has no title row: its content says what it is in its first line (a
   * stat's label, a habit's name) and the header's buttons float over the top right corner. Set
   * this when the content cannot name itself, to keep the title row on S too.
   */
  keepTitleWhenSmall?: boolean
  /**
   * The content fills the card edge to edge at every size, with no title row (like S): for cards
   * that are a surface of their own, such as a sticky note. The title still shows while editing.
   */
  bleed?: boolean
  /**
   * Buttons in the card's header next to its title (e.g. a counter's reset). Like the settings
   * button, the host shows them on hover or focus (always on touch screens), not the card.
   */
  // oxlint-disable-next-line no-explicit-any
  headerActions?: ComponentType<CardProps<any>>
  description?: Message
}

/**
 * A card's settings: `component` if given, else a form generated from `schema` (texts
 * `settings_card_<card id>_<field>_label|_description`, dots and dashes as underscores). `fields`
 * hides fields the card itself writes (a counter's value) or orders them. The schema's JSON Schema
 * is exported to the backend for validation. `component` also gets the board's `scope`; make it
 * `preloadable()` so the form's code loads only when the dialog opens.
 */
export type CardSettings = {
  schema: ZodType
  // oxlint-disable-next-line no-explicit-any
  component?: ComponentType<{ value: any; onChange: (value: any) => void; scope?: Scope }>
  fields?: FieldOverrides
}

/** A card of a module's default layout; `size` falls back to the card's `defaultSize`. */
type BoardSlot = { card: string; size?: CardSize }

export type SettingsLevel = 'account' | 'program' | 'term' | 'course'

export type SettingsSectionProps = { scope?: Scope }

/**
 * Where a section sits in the settings navigation (M11 §5.1). A section without a group goes to
 * 'general'. Program, term and course share one set of groups (general, grades, calendar, tasks,
 * files, lms) so a name means the same thing at every level.
 */
export type SettingsGroup =
  | 'general'
  | 'grades'
  | 'account'
  | 'preferences'
  | 'notifications'
  | 'calendar'
  | 'ai-models'
  | 'ai-usage'
  | 'ai-sem'
  | 'api-mcp'
  | 'tasks'
  | 'files'
  | 'lms'
  | 'plugins'
  | 'data'
  | 'desktop'
  | 'about'

export type FieldControl = 'switch' | 'select' | 'segmented' | 'number' | 'text' | 'time'

/** Tweaks for a form generated from a namespace's JSON Schema. */
export type FieldOverrides = {
  /** Fields in the order to show; fields not listed follow in schema order. */
  order?: readonly string[]
  /** Fields to leave out of the form. */
  hidden?: readonly string[]
  /** Force a control instead of the one picked from the field's type. */
  controls?: Readonly<Record<string, FieldControl>>
  /**
   * Fields shown only while a switch field of the same form is on, as `{ field: switchField }`
   * (quiet hours' times under "Quiet hours"). They open below the switch's row.
   */
  when?: Readonly<Record<string, string>>
  /**
   * Pairs of time fields that are one setting, as `{ start: { end, sameDay? } }`: one row with
   * "from – to", named by `settings_<namespace>_<start>_range`. `sameDay`: the end comes after
   * the start (up to midnight); otherwise the range may run past midnight.
   */
  ranges?: Readonly<Record<string, { end: string; sameDay?: boolean }>>
}

type SettingsSectionBase = {
  id: string
  level: SettingsLevel
  group?: SettingsGroup
  title: Message
  description?: Message
  icon?: LucideIcon
  order: number
  /**
   * The section is its group's own page (Plugins, About…), or its rows say it all (Delete
   * program): in its group it shows no heading of its own; the pane's title names it.
   */
  untitled?: boolean
  /** Marks a plugin's section: shown on its plugin page (M10), not in the settings navigation. */
  pluginId?: string
  /**
   * Whether the section is there for this account: how it is reached decides what makes sense
   * (`signs_in`, `reachable`, `connectable`, M19 §4). Left out: always. A section without it has no entry in the
   * navigation or in search, and its group goes with its last section.
   */
  shown?: (user: UserOut) => boolean
}

/**
 * A settings section (M11 §5.1): either a custom `component`, or a `namespace` registered in
 * the backend with `register_settings`, for which the form is generated from its schema. Field
 * texts come from the messages `settings_<namespace>_<field>_label|_description` and
 * `..._option_<value>` (dots and dashes in the namespace become underscores).
 */
export type SettingsSectionContribution = SettingsSectionBase &
  (
    | {
        component: Lazy<SettingsSectionProps>
        /**
         * Loads what the section shows when it opens, so the dialog can show its group complete
         * instead of titles over spinners that then push the page down (M11 §5.2). The dialog
         * calls it with the section's code when its group is about to show (keeping the previous
         * one up until it resolves, at most a moment), when settings are opened, and when an entry
         * point or the group's button is hovered or focused. Use `queryClient.ensureQueryData` with the options the section's queries use: it
         * waits only for what is not cached, and a read that needs another's result chains on it.
         * Errors are ignored (the section shows them). Sections whose content needs no request
         * leave it out; `namespace` sections need none, the dialog loads their schema and values.
         * `modules` are the modules in use, for what other modules contribute to the section.
         */
        prefetch?: (
          scope: Scope | undefined,
          queryClient: QueryClient,
          options: { modules: readonly ModuleManifest[] },
        ) => Promise<unknown>
        /**
         * The rows settings search finds in the section (M11 §5.2), loaded when the search box is
         * focused: `() => import('./settings/search').then((s) => s.appearance)` (named exports,
         * one per section). Each row's component passes the same `id` as `searchId`, which makes
         * it the target of a result; a row not to be found passes `searchId={null}`. A namespace
         * form the section shows is declared as `{ namespace, fields, params }` and found from
         * its schema.
         * `null` when the section has no rows of its own to find (a list of the user's data, a
         * single action): its title and description are still found.
         */
        search: (() => Promise<readonly SettingsSearchRow[]>) | null
        /**
         * Whether the section shows anything for this user here (a feature this server has turned
         * off, CalDAV say): settings search leaves out a section that does not, rows and all.
         * Left out: always.
         */
        available?: Availability
        namespace?: undefined
        fields?: undefined
      }
    | {
        namespace: string
        fields?: FieldOverrides
        component?: undefined
        prefetch?: undefined
        /** Found from the namespace's schema and texts. */
        search?: undefined
        available?: undefined
      }
  )

/**
 * Whether a settings section or a row of it shows for this user here (M11 §5.2), asked when the
 * settings search box is focused. Read with `queryClient.ensureQueryData`, the options the
 * section's queries use (cached, so at once once the section has been opened) and `retry: false`:
 * `async (scope, queryClient) => (await queryClient.ensureQueryData({ ...x(…), retry: false }))
 * .available`. A check that fails or has not answered within `SHORT_WAIT_MS` (`lib/short-wait.ts`)
 * counts as shown: search waits for no read longer than that.
 */
export type Availability = (scope: Scope | undefined, queryClient: QueryClient) => Promise<boolean>

/**
 * What settings search finds in a custom section (M11 §5.2): a row the section declares, or a
 * namespace form the section shows, whose rows come from the namespace's schema like a namespace
 * section's.
 */
export type SettingsSearchRow = DeclaredSearchRow | NamespaceSearchRows

/** A row of a custom section. The texts are message functions, matched in every language. */
export type DeclaredSearchRow = {
  /** The row's `searchId`; unique in its section, without dots. */
  id: string
  label: Message
  description?: Message
  /** The names of its choices (theme: System, Light, Dark), found in every language too. */
  options?: readonly Message[]
  /** Other words for it, in any language. */
  keywords?: readonly string[]
  /**
   * Whether the row shows for this user here (an AI task's row once a provider is there, a row
   * of a linked course): search leaves it out when it does not. Left out: the row always shows.
   */
  available?: Availability
  namespace?: undefined
}

/**
 * A `NamespaceForm` inside a custom section, with the `fields` and `params` the section passes
 * it. Its rows' ids are `<namespace>.<field>` (`namespaceSearchId`), as the form marks them.
 */
export type NamespaceSearchRows = {
  namespace: string
  fields?: FieldOverrides
  /** Values its texts take (`{provider}`); the index has no platform, so a generic name. */
  params?: Readonly<Record<string, string>>
  /**
   * Whether the form shows (as a row's `available`). Its fields under a switch (`fields.when`)
   * are found only while the switch is on, from the form's values.
   */
  available?: Availability
}

export type CommandContext = {
  /** The scope of the page the palette was opened on. */
  scope?: Scope
  /** The Program being viewed (also on account settings pages). */
  programId?: string
  navigate: (to: string) => void
  /** For commands that need data: read it through the cache (`fetchQuery`). */
  queryClient: QueryClient
}

/**
 * An entry of the command palette (M10 §5.4). It runs code, navigates (`to`), or opens a
 * second list (`useChildren`, a hook called while that list is open, e.g. "Switch term →"). `scopes` limits it to pages of those scopes.
 */
export type CommandContribution = {
  id: string
  title: Message
  keywords?: readonly string[]
  icon?: LucideIcon
  scopes?: readonly ScopeKind[]
  /** Hides the command when it cannot run here, e.g. "Add card" on a page without a board. */
  isAvailable?: (ctx: CommandContext) => boolean
  /** A shortcut shown next to the command (the shortcut itself is registered with `useHotkey`). */
  hotkey?: string
} & (
  | { run: (ctx: CommandContext) => void | Promise<void> }
  | { to: string }
  | { useChildren: (ctx: CommandContext) => readonly CommandChild[] }
)

/** An entry of a command's second-level list. */
export type CommandChild = {
  id: string
  title: string
  subtitle?: string
  keywords?: readonly string[]
  icon?: LucideIcon
  /** A colour dot, e.g. a course colour. */
  dot?: string
} & ({ run: (ctx: CommandContext) => void | Promise<void> } | { to: string })

/**
 * Entries of the palette's "Navigation" group besides the scope's pages (M10 §5.4), e.g. the
 * terms and courses of the Program. `useItems` is a hook, called while the palette is open.
 */
export type NavigationSourceContribution = {
  id: string
  useItems: (ctx: CommandContext) => readonly CommandChild[]
}

/** The AI assistant (M12): `Cmd/Ctrl + J` and the palette's "Ask AI" call `open`. */
export type AssistantContribution = {
  /** Without a question it toggles the panel; with one it asks it in a new conversation. */
  open: (ctx: CommandContext, question?: string) => void
  /** Whether the panel is open (for `useSyncExternalStore`), e.g. to highlight its entry. */
  panel: { subscribe: (listener: () => void) => () => void; isOpen: () => boolean }
  /**
   * The conversation the full page shows or showed last (null: a new one), for
   * `useSyncExternalStore`: the entries that open the page go back to it.
   */
  page: { subscribe: (listener: () => void) => () => void; sessionId: () => string | null }
  /**
   * Wraps the app shell's content and docks the panel beside it (M12 §6.1). The Program route
   * preloads it with the shell.
   */
  Dock: Lazy<{ children: ReactNode }>
  /** The assistant on a phone (M17): a tab after the pages' tabs, at the full page's addresses. */
  mobile?: Lazy<{ programId: string; sessionId: string | null }>
}

/**
 * A calendar source's label, icon and click behaviour in the calendar (M04 §5.2). The data itself
 * always comes from the backend source of the same name (`calendar.occurrence.list`).
 */
/** What a calendar source's "new" form gets: the slot picked, in Program wall-clock time. */
export type CalendarCreateProps = {
  programId: string
  termId: string
  /** `yyyy-MM-ddTHH:mm`; for an all-day slot the time is `00:00`. */
  start: string
  allDay: boolean
  /** Saved: the calendar refetches and closes the dialog. */
  onDone: () => void
  onCancel: () => void
}

/** A calendar source's "open" (`CalendarSourceContribution.open`). */
export type CalendarOpenAction = {
  /** The button's text, e.g. "Open in Canvas". */
  Label: ComponentType<{ programId: string; occurrence: Occurrence }>
  /** Trails the text: the default (an arrow) leads within the app, an external link out of it. */
  icon?: LucideIcon
  /** Whether this item leads anywhere, e.g. an event only with a course; default every item. */
  available?: (occurrence: Occurrence) => boolean
  run: (occurrence: Occurrence, navigate: (to: string) => void, ctx: { programId: string }) => void
}

export type CalendarSourceContribution = {
  /** Backend source name, e.g. 'tasks.due'. */
  source: string
  label: Message
  icon: LucideIcon
  /** Shown before the user changes the calendar's filters. */
  defaultVisible: boolean
  /**
   * Items from another service (M09: the Program's learning platform): its mark on each item and
   * in the details. Small: it sits next to the item's title.
   */
  Mark?: ComponentType<{ programId: string }>
  /**
   * A line under the source in the calendar's filters: what the user should know about its items
   * (M09: course calendars the sync has not read yet). Renders nothing when there is nothing.
   */
  Note?: ComponentType<{ programId: string }>
  /**
   * Where an item leads: the button at the foot of its details, and the item's row in the
   * schedule cards. Without it the details have no open action and the rows stay plain text.
   */
  open?: CalendarOpenAction
  /**
   * More ways from an occurrence's details, under `open` (M05: a to-do's assignment). Renders
   * nothing for occurrences it has nothing for; `close` closes the details.
   */
  More?: ComponentType<{ programId: string; occurrence: Occurrence; close: () => void }>
  /**
   * Items can be checked off: a checkbox on the item and in its details (status `done` when
   * finished). Resolves once saved; the source refreshes its own queries, and the change's own
   * event then fetches nothing more (M00 §4.7).
   */
  complete?: (
    occurrence: Occurrence,
    completed: boolean,
    queryClient: QueryClient,
  ) => Promise<unknown>
  /**
   * Items can be dragged to another day or time (`time` null: all day). An item it returns false
   * for stays put, e.g. a task whose date follows an assessment. Resolves once saved, with the
   * source's queries refreshed as for `complete`.
   */
  reschedule?: {
    allowed: (occurrence: Occurrence) => boolean
    save: (
      occurrence: Occurrence,
      due: { date: string; time: string | null },
      queryClient: QueryClient,
    ) => Promise<unknown>
  }
  /** Items can be created from the calendar: a choice next to "event" in its new dialog. */
  create?: { label: Message; form: Preloadable<CalendarCreateProps> }
}

export type SearchResult = {
  id: string
  title: string
  subtitle?: string
  to: string
  /** Instead of the provider's icon (a file's type). */
  icon?: LucideIcon
}

/**
 * Results for the global search (command palette, M10), shown as a group of their own under
 * `title`. Keep `search` light (import its code on demand): manifests are part of the entry.
 */
export type SearchProviderContribution = {
  id: string
  title: Message
  icon: LucideIcon
  /** Where its group sits among the others: tasks 10, assessments 20, files 30, announcements 40. */
  order: number
  /** Read through `queryClient`, so data a page has loaded is searched without asking again. */
  search: (
    query: string,
    scope: Scope | undefined,
    queryClient: QueryClient,
  ) => Promise<SearchResult[]>
}

/** One line of the sidebar status bar: something still in progress the user should see anywhere. */
export type StatusItem = {
  icon: LucideIcon
  label: string
  /** 0–100; shows a thin bar under the label. */
  progress?: number
  /** Where clicking the line goes. */
  to?: string
  /** `accent`: something waits for the user. */
  tone?: 'default' | 'success' | 'error' | 'accent'
  /** A spinner instead of the icon. */
  spin?: boolean
  /** Short state at the line's end ("3 hours ago", "3/6"), muted. */
  meta?: string
  /** A count at the line's end, in the accent color (what waits for the user). */
  badge?: number
  /** The tooltip, when the line says more than its label (an error's reason). */
  hint?: string
  /**
   * Where the line ranks when more want to show than fit (M10 §5.6): errors, then what waits
   * for the user, running work, timers and resting states. By default `error` for an error
   * tone, otherwise `running`. A line keeps its rank while its state changes in place.
   */
  rank?: StatusRank
  /**
   * Opened in a popover from the line, instead of following `to`. While it is open the line stays,
   * with its panel, even if the hook returns null meanwhile (M10 §5.6).
   */
  Panel?: ComponentType<{ onClose: () => void }>
  /**
   * What its panel reads when it opens, when the line itself does not read it: fetched when the
   * line is hovered or focused, and waited for (at most `SHORT_WAIT_MS`) before the panel opens,
   * so the panel opens with its content instead of a spinner that then grows.
   */
  prefetch?: (queryClient: QueryClient) => Promise<unknown>
  /**
   * The failures its panel lists (job ids): once the panel closes they count as seen, and
   * `useSeenFailures()` (`app/host/status-lifecycle.ts`) returns them from then on.
   */
  failures?: readonly string[]
  /** Run when the line is clicked (e.g. opens a dialog where the work stands), instead of `to`. */
  onSelect?: () => void
}

export type StatusRank = 'error' | 'attention' | 'running' | 'timer' | 'idle'

/**
 * Rendered at the bottom of the sidebar by the host (M10): a running timer, a background or AI
 * task, a sync's state. Not for notifications. `order` breaks ties between lines of the same rank.
 */
export type StatusItemContribution = {
  id: string
  order: number
  /**
   * Loads the line's hook, e.g. `() => import('./status-line').then((m) => m.useImportLine)`;
   * the hook returning null hides the line. The signed-in shell loads it, so the hook, its texts
   * and icons stay out of the sign-in page. Its panel is loaded as soon as the line shows: keep
   * what the line and the panel import light (`pnpm lint` checks it, `scripts/check-entry.mjs`).
   */
  load: () => Promise<() => StatusItem | null>
}

/**
 * How the status bar names a kind of background job (`core_jobs.kind`) and where clicking it goes
 * (M10 §5.6).
 */
export type JobKindContribution = {
  kind: string
  title: Message
  /** The page the job belongs to; `job.result` is available once it has finished. */
  to?: (job: JobOut) => string | undefined
}

/** The generated client's operations (`coreJobList`, …): what a query key's `_id` names. */
export type OperationId = {
  [K in keyof typeof sdk]: (typeof sdk)[K] extends (...args: never[]) => unknown ? K : never
}[keyof typeof sdk]

/** `operationId` of a generated query (e.g. `coreJobList`): all its cached queries are refetched. */
export type QueryKeyPrefix = OperationId

/**
 * Part of a generated query key: the cached queries whose key contains it are refetched, e.g.
 * `{ _id: 'gradingGradebookGet', path: { course_id } }` refetches one course's gradebook only.
 */
export type QueryMatch = { readonly _id: QueryKeyPrefix } & Readonly<Record<string, unknown>>

/**
 * What an SSE event refetches: whole operations, or what a function of its data names. The
 * function may look at the cache, e.g. to skip a list the event cannot change.
 */
export type InvalidationTarget =
  | QueryKeyPrefix
  | ((
      data: Readonly<Record<string, unknown>>,
      queryClient: QueryClient,
    ) => readonly (QueryKeyPrefix | QueryMatch)[])

/**
 * What an SSE event that carries the new values does to the cache: it writes them into the
 * cached queries (`setQueriesData`) instead of fetching them again, e.g. a job's progress or a
 * file's processing status. Runs after the event's invalidation targets were worked out, so a
 * target function still sees the cache as it was before the event. An updater returns
 * `undefined` for a query it leaves as it was (the event names a row the list does not have):
 * returning the data it was given would still count as a new answer, clearing the query's
 * invalidation (TanStack writes anything but `undefined`).
 */
export type RealtimeUpdate = (
  data: Readonly<Record<string, unknown>>,
  queryClient: QueryClient,
) => void

/** Part of a query key's first element, e.g. `{ path: { course_id } }`; `{}` matches every read. */
export type KeptQueryMatch = Readonly<Record<string, unknown>>

/** An answer read on an earlier day, as it is `today`. */
export type KeptByDate = (data: unknown, today: string) => unknown

/** Reads the browser keeps between visits (`app/kept-queries.ts`). */
export type KeptQueries = {
  /** Generated operation ids; every component reading one of them shares the kept copy. */
  operations: readonly string[]
  /**
   * Of `operations`, those whose answer depends on today's date (today's classes, a term's
   * current week, tasks due today): a copy read on an earlier day is not shown.
   */
  sameDay?: readonly string[]
  /**
   * Of `operations`, those whose answer depends on today's date only in values that can be worked
   * out again (which term is current, its week), by operation: `(data, today)` returns the answer
   * as it is `today` (`YYYY-MM-DD` where its Program is). A copy read on an earlier day is shown
   * so. An operation is here or in `sameDay`, not both.
   */
  byDate?: Readonly<Record<string, KeptByDate>>
  /**
   * SSE event type → the kept reads that stopped describing the same thing (a course linked to
   * another one on its platform). They are deleted, in the browser and in memory, instead of
   * being shown once more; data that only changed needs no entry, it is refetched as usual.
   */
  dropOn?: Readonly<
    Record<string, (data: Readonly<Record<string, unknown>>) => readonly KeptQueryMatch[]>
  >
}

/**
 * What files dropped on a page start (M08: an import of them). While files are dragged over the
 * page, the first contribution for it whose `accept` takes them all shows its `label` in the drop
 * overlay, and gets them when they are dropped.
 */
export type FileDropContribution = {
  id: string
  /** The pages it is offered on, as `<scope kind>/<page id>` (e.g. `course/grades`). */
  pages: readonly string[]
  /** MIME type → extensions, as react-dropzone's `accept`. */
  accept: Readonly<Record<string, readonly string[]>>
  /**
   * What dropping does, as the overlay says it: "Drop to import the syllabus". Read from the query
   * cache when the drag starts, so it can say what is really going to happen (an import already
   * waiting opens instead).
   */
  label: (scope: Scope, queryClient: QueryClient) => string
  onDrop: (scope: Scope, files: File[]) => void
}

/**
 * A component of the whole signed-in app (`overlays`). One that looks different on a phone (M17:
 * a dialog there is a page that slides up) gives both, and the shell that is on screen picks.
 */
export type Overlay = ComponentType | { desktop: ComponentType; phone: ComponentType }

/**
 * A tab of the phone's tab bar (M17) at a Program address that is a route of its own on the
 * desktop rather than a page (`/p/<program>/<id>`, e.g. "Terms & courses"): on a phone that
 * address opens `component`. With `courses`, it is where the courses are listed: it stays selected
 * inside a course, and the course's back link returns to it.
 */
export type MobileTabContribution = {
  id: string
  order: number
  title: Message
  icon: LucideIcon
  component: Lazy<PageProps>
  courses?: true
}

export type ModuleManifest = {
  id: string
  /** 'core' cannot be uninstalled; 'plugin' is installed per account (M10). */
  kind: 'core' | 'plugin'
  name: Message
  description: Message
  icon: LucideIcon
  /** What a plugin needs before it is useful, shown on its catalog page (M10 §5.3). */
  requirements?: Message
  pages?: readonly PageContribution[]
  /** Phone tabs at Program addresses that are routes of their own on the desktop (M17). */
  mobileTabs?: readonly MobileTabContribution[]
  cards?: readonly CardContribution[]
  settingsSections?: readonly SettingsSectionContribution[]
  commands?: readonly CommandContribution[]
  navigationSources?: readonly NavigationSourceContribution[]
  /** At most one module provides the assistant. */
  assistant?: AssistantContribution
  calendarSources?: readonly CalendarSourceContribution[]
  searchProviders?: readonly SearchProviderContribution[]
  statusItems?: readonly StatusItemContribution[]
  jobKinds?: readonly JobKindContribution[]
  /**
   * Components rendered once for the whole signed-in app, e.g. a dialog other modules open
   * through a function (the import review that `launch()` of an import source opens, M08). Each
   * is in a silent boundary of its own (`app/host/Overlays.tsx`): one that fails shows nothing.
   */
  overlays?: readonly Overlay[]
  /** What files dropped on a page start, e.g. an import (M08). */
  fileDrops?: readonly FileDropContribution[]
  /** Contributions to other modules' extension points, keyed `'<module>.<point>'`. */
  extensions?: Readonly<Record<string, readonly unknown[]>>
  /** Cards placed on new boards of each kind, appended in registry order (M10 §2). */
  defaultBoard?: Readonly<Partial<Record<BoardKind, readonly BoardSlot[]>>>
  /** Prefixes of the UI state keys the module reads (`useUiPref`), prefetched at sign-in. */
  uiPrefPrefixes?: readonly string[]
  /** Reads kept in the browser between visits, shown at once when a view opens again. */
  keptQueries?: KeptQueries
  /**
   * SSE event type → queries to refetch when it arrives (see `app/realtime.ts`). For an event
   * that carries the new values themselves, use `realtimeUpdates` instead.
   */
  realtimeInvalidations?: Readonly<Record<string, readonly InvalidationTarget[]>>
  /** SSE event type → how its values are written into the cache, with no request. */
  realtimeUpdates?: Readonly<Record<string, RealtimeUpdate>>
}

/** The part of a module that reacts to SSE events; the host has its own (`app/host/realtime.ts`). */
export type RealtimeContribution = Pick<
  ModuleManifest,
  'id' | 'realtimeInvalidations' | 'realtimeUpdates'
>

export function defineModule<const M extends ModuleManifest>(manifest: M): M {
  return manifest
}

/** URL of a scope, or of one of its pages (M00 §4.3). */
export function scopePath(scope: Scope, pageId?: string): string {
  const base =
    scope.kind === 'program'
      ? `/p/${scope.programId}`
      : scope.kind === 'term'
        ? `/p/${scope.programId}/t/${scope.termId}`
        : `/p/${scope.programId}/c/${scope.courseId}`
  return pageId ? `${base}/${pageId}` : base
}
