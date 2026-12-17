import { lazy } from 'react'
import { expect, test, vi } from 'vitest'
import { layoutsBoardGetOptions, pluginsCatalogListOptions } from '@semestra/api-client/react-query'
import { QueryClient } from '@tanstack/react-query'
import {
  builtInModules,
  installedModules,
  prefetchPage,
  prefetchProgramRoute,
  preloadPage,
  preloadProgramRoute,
} from './registry'
import { LOCAL_WAIT_MS } from '@/lib/local-wait'
import { PHONE_QUERY } from './device'
import { pageComponent, preloadable } from './extensions'
import type { CardContribution, ModuleManifest } from './extensions'
import { Board } from './board/on-demand'

const PROGRAM = { kind: 'program', programId: 'p1' } as const
const TERM = { kind: 'term', programId: 'p1', termId: 't1' } as const
const COURSE = { kind: 'course', programId: 'p1', courseId: 'c1' } as const

const canPreload = (part: unknown) =>
  (typeof part === 'function' || (typeof part === 'object' && part !== null)) && 'preload' in part

test('every lazy page (in each of its scopes), card, settings section and calendar form of a built-in module can preload', async () => {
  const cardSettings = new Map<string, unknown>()
  for (const card of builtInModules.flatMap((module) => module.cards ?? [])) {
    if (card.settings) cardSettings.set(card.id, (await card.settings()).default.component)
  }
  const plain = builtInModules.flatMap((module) => [
    // A page with a component per scope has one for each of its scopes; a board page has none.
    ...(module.pages ?? []).flatMap((page) =>
      (page.board ? [] : page.scopes)
        .filter((scope) => !canPreload(pageComponent(page, scope)))
        .map((scope) => `${module.id}:${page.id}:${scope}`),
    ),
    ...(module.pages ?? [])
      .filter((page) => page.mobile && !canPreload(page.mobile.component))
      .map((page) => `${module.id}:${page.id}:mobile`),
    ...(module.mobileTabs ?? [])
      .filter((tab) => !canPreload(tab.component))
      .map((tab) => `${module.id}:${tab.id}`),
    ...(module.cards ?? []).flatMap((card) =>
      [card.component, cardSettings.get(card.id)]
        .filter((part) => part !== undefined && !canPreload(part))
        .map(() => `${module.id}:${card.id}`),
    ),
    ...(module.settingsSections ?? [])
      .filter((section) => section.component !== undefined && !canPreload(section.component))
      .map((section) => `${module.id}:${section.id}`),
    ...(module.calendarSources ?? [])
      .filter((source) => source.create && !canPreload(source.create.form))
      .map((source) => `${module.id}:${source.source}`),
  ])
  expect(plain).toEqual([])
})

test('preloadPage loads the code of the page with that id in that scope only', () => {
  type Load = () => Promise<never>
  const pending = () => new Promise<never>(() => {})
  const load = vi.fn<Load>(pending)
  const other = vi.fn<Load>(pending)
  const page = (id: string, scopes: ('program' | 'course')[], loader: Load) => ({
    id,
    scopes,
    title: () => id,
    icon: (() => null) as never,
    component: preloadable(loader),
    order: 1,
  })
  const modules = [
    {
      id: 'demo',
      pages: [
        page('files', ['course'], load),
        page('grades', ['course'], other),
        { ...page('plain', ['course'], other), component: lazy(other) },
      ],
    },
  ] as unknown as ModuleManifest[]

  const queryClient = new QueryClient()
  preloadPage(PROGRAM, 'files', queryClient, { modules })
  expect(load).not.toHaveBeenCalled()
  preloadPage(COURSE, 'files', queryClient, { modules })
  expect(load).toHaveBeenCalledTimes(1)
  expect(other).not.toHaveBeenCalled()
  preloadPage(COURSE, 'plain', queryClient, { modules })
  expect(other).not.toHaveBeenCalled()
})

test("a page with a component per scope loads only that scope's", () => {
  type Load = () => Promise<never>
  const course = vi.fn<Load>(() => new Promise<never>(() => {}))
  const term = vi.fn<Load>(() => new Promise<never>(() => {}))
  const modules = [
    {
      id: 'demo',
      pages: [
        {
          id: 'grades',
          scopes: ['course', 'term'],
          title: () => 'grades',
          icon: (() => null) as never,
          component: { course: preloadable(course), term: preloadable(term) },
          order: 1,
        },
      ],
    },
  ] as unknown as ModuleManifest[]

  preloadPage(TERM, 'grades', new QueryClient(), { modules })
  expect(term).toHaveBeenCalledTimes(1)
  expect(course).not.toHaveBeenCalled()
})

function boardPage(
  cards: Record<'shown' | 'notShown' | 'away', () => Promise<never>>,
): ModuleManifest[] {
  const card = (id: string, scopes: CardContribution['scopes'], load: () => Promise<never>) =>
    ({
      id,
      scopes,
      title: () => id,
      icon: (() => null) as never,
      sizes: ['m'],
      defaultSize: 'm',
      component: preloadable(load),
      multiple: false,
      prefetch: null,
    }) satisfies CardContribution
  return [
    {
      id: 'demo',
      kind: 'core',
      name: () => 'demo',
      description: () => 'demo',
      icon: (() => null) as never,
      pages: [
        {
          id: 'overview',
          scopes: ['term'],
          title: () => 'overview',
          icon: (() => null) as never,
          board: 'scope',
          order: 1,
        },
      ],
      cards: [
        card('term-card', ['term'], cards.shown),
        card('other-term-card', ['term'], cards.notShown),
        card('today-card', ['today'], cards.away),
      ],
    },
  ]
}

const TERM_BOARD = layoutsBoardGetOptions({ path: { scope_type: 'term', scope_id: 't1' } }).queryKey

test('preloadPage waits for the code of the cards on a board it already knows', async () => {
  const pending = () => new Promise<never>(() => {})
  let loaded = () => {}
  const shown = vi.fn<() => Promise<never>>(
    () =>
      new Promise<never>((resolve) => (loaded = () => resolve({ default: () => null } as never))),
  )
  const notShown = vi.fn<() => Promise<never>>(pending)
  const away = vi.fn<() => Promise<never>>(pending)
  const queryClient = new QueryClient()
  // Kept from the last visit, or cached.
  queryClient.setQueryData(TERM_BOARD, {
    cards: [{ card_id: 'term-card' }, { card_id: 'today-card' }],
  } as never)

  let done = false
  const page = preloadPage(TERM, 'overview', queryClient, {
    modules: boardPage({ shown, notShown, away }),
  }).then(() => (done = true))
  await vi.waitFor(() => expect(shown).toHaveBeenCalledTimes(1))
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(done).toBe(false)
  loaded()
  await page
  expect(notShown).not.toHaveBeenCalled()
  expect(away).not.toHaveBeenCalled()
})

test("preloadPage waits for the board's own code on a board page", async () => {
  const pending = () => new Promise<never>(() => {})
  let loaded = () => {}
  const board = vi
    .spyOn(Board, 'preload')
    .mockImplementation(() => new Promise<void>((resolve) => (loaded = resolve)))
  try {
    const queryClient = new QueryClient()
    void queryClient.prefetchQuery({ queryKey: TERM_BOARD, queryFn: pending })
    let done = false
    // The layout is still loading: only the page's code is waited for.
    const page = preloadPage(TERM, 'overview', queryClient, {
      modules: boardPage({ shown: pending, notShown: pending, away: pending }),
    }).then(() => (done = true))
    expect(board).toHaveBeenCalledTimes(1)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(done).toBe(false)
    loaded()
    await page
  } finally {
    board.mockRestore()
  }
})

test('preloadPage waits for the cards of a known board for LOCAL_WAIT_MS at most', async () => {
  vi.useFakeTimers()
  try {
    const pending = () => new Promise<never>(() => {})
    const shown = vi.fn<() => Promise<never>>(pending)
    const queryClient = new QueryClient()
    queryClient.setQueryData(TERM_BOARD, { cards: [{ card_id: 'term-card' }] } as never)

    let done = false
    void preloadPage(TERM, 'overview', queryClient, {
      modules: boardPage({ shown, notShown: pending, away: pending }),
    }).then(() => (done = true))
    await vi.advanceTimersByTimeAsync(LOCAL_WAIT_MS - 1)
    expect(shown).toHaveBeenCalledTimes(1)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(done).toBe(true)
  } finally {
    vi.useRealTimers()
  }
})

test('preloadPage does not wait for a board whose layout is still loading', async () => {
  const pending = () => new Promise<never>(() => {})
  const shown = vi.fn<() => Promise<never>>(pending)
  const queryClient = new QueryClient()
  void queryClient.prefetchQuery({ queryKey: TERM_BOARD, queryFn: pending })

  // Resolves with the page's code, although the layout never arrives.
  await preloadPage(TERM, 'overview', queryClient, {
    modules: boardPage({ shown, notShown: pending, away: pending }),
  })
  expect(shown).not.toHaveBeenCalled()
})

test("prefetchPage starts the page's data, and on a navigation its cards' data", async () => {
  const pending = () => new Promise<never>(() => {})
  const prefetch = vi.fn<(scope: unknown, queryClient: QueryClient, options: unknown) => void>()
  const modules = [
    {
      id: 'demo',
      kind: 'core',
      pages: [
        {
          id: 'files',
          scopes: ['course'],
          title: () => 'files',
          icon: (() => null) as never,
          component: preloadable(() => new Promise<never>(() => {})),
          prefetch,
          order: 1,
        },
      ],
    },
  ] as unknown as ModuleManifest[]
  const queryClient = new QueryClient()

  prefetchPage(COURSE, 'files', queryClient, { modules })
  expect(prefetch).toHaveBeenCalledWith(COURSE, queryClient, { preload: false, modules })

  // A board page: its cards' data starts once the layout is known, except for a hovered link.
  const cardData = vi.fn<() => void>()
  const board = boardPage({ shown: pending, notShown: pending, away: pending })
  const cards = board[0]!.cards!.map((card) => ({ ...card, prefetch: cardData }))
  const withData: ModuleManifest[] = [{ ...board[0]!, cards }]
  queryClient.setQueryData(TERM_BOARD, { cards: [{ card_id: 'term-card' }] } as never)
  prefetchPage(TERM, 'overview', queryClient, { modules: withData, preload: true })
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(cardData).not.toHaveBeenCalled()
  prefetchPage(TERM, 'overview', queryClient, { modules: withData })
  await vi.waitFor(() => expect(cardData).toHaveBeenCalledTimes(1))
  expect(cardData).toHaveBeenCalledWith(TERM, queryClient, { modules: withData })
})

test('installedModules leaves out plugins the account has not installed', () => {
  const modules = [
    { id: 'core-one', kind: 'core' },
    { id: 'plugin-on', kind: 'plugin' },
    { id: 'plugin-off', kind: 'plugin' },
  ] as unknown as ModuleManifest[]
  const queryClient = new QueryClient()
  const ids = (list: readonly ModuleManifest[]) => list.map((m) => m.id)

  // Catalog not loaded yet: core modules only.
  expect(ids(installedModules(queryClient, modules))).toEqual(['core-one'])

  queryClient.setQueryData(pluginsCatalogListOptions().queryKey, {
    items: [
      { id: 'plugin-on', installed: true },
      { id: 'plugin-off', installed: false },
    ],
  } as never)
  expect(ids(installedModules(queryClient, modules))).toEqual(['core-one', 'plugin-on'])
})

test('preloadPage waits until the page code has loaded', async () => {
  let finish = () => {}
  const load = () =>
    new Promise<{ default: () => null }>((done) => (finish = () => done({ default: () => null })))
  const modules = [
    {
      id: 'demo',
      pages: [
        {
          id: 'files',
          scopes: ['course'],
          title: () => 'files',
          icon: (() => null) as never,
          component: preloadable(load),
          order: 1,
        },
      ],
    },
  ] as unknown as ModuleManifest[]

  let done = false
  const loading = preloadPage(COURSE, 'files', new QueryClient(), { modules }).then(
    () => (done = true),
  )
  await Promise.resolve()
  expect(done).toBe(false)
  finish()
  await loading
  expect(done).toBe(true)
})

test('a route of its own loads its desktop page on a computer and only its phone tab on a phone', async () => {
  type Load = () => Promise<never>
  const desktop = vi.fn<Load>(() => new Promise<never>(() => {}))
  const phone = vi.fn<Load>(() => new Promise<never>(() => {}))
  const modules = [
    {
      id: 'demo',
      kind: 'core',
      mobileTabs: [{ id: 'academics', order: 0, component: preloadable(phone) }],
    },
  ] as unknown as ModuleManifest[]
  const page = preloadable(desktop)
  void preloadProgramRoute('p1', 'academics', page, new QueryClient(), modules)
  expect(desktop).toHaveBeenCalledTimes(1)
  expect(phone).not.toHaveBeenCalled()

  // The desktop page's data.
  const prefetch = vi.fn<() => void>()
  const queryClient = new QueryClient()
  prefetchProgramRoute('p1', 'academics', queryClient, { prefetch }, modules)
  expect(prefetch).toHaveBeenCalledWith(PROGRAM, queryClient, { preload: false, modules })

  vi.stubGlobal('window', { matchMedia: (query: string) => ({ matches: query === PHONE_QUERY }) })
  void preloadProgramRoute('p1', 'academics', preloadable(desktop), new QueryClient(), modules)
  expect(phone).toHaveBeenCalledTimes(1)
  expect(desktop).toHaveBeenCalledTimes(1)
  vi.unstubAllGlobals()
})
