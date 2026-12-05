import { readFileSync } from 'node:fs'
import path from 'node:path'
import { lazy } from 'react'
import { expect, test, vi } from 'vitest'
import { layoutsBoardGetOptions, pluginsCatalogListOptions } from '@semestra/api-client/react-query'
import { QueryClient } from '@tanstack/react-query'
import { builtInModules, installedModules, preloadPage, preloadProgramRoute } from './registry'
import { HOST_REALTIME } from './host/realtime'
import { PHONE_QUERY } from './mobile/phone'
import { preloadable } from './extensions'
import type { ModuleManifest } from './extensions'

const PROGRAM = { kind: 'program', programId: 'p1' } as const
const TERM = { kind: 'term', programId: 'p1', termId: 't1' } as const
const COURSE = { kind: 'course', programId: 'p1', courseId: 'c1' } as const

const canPreload = (part: unknown) =>
  (typeof part === 'function' || (typeof part === 'object' && part !== null)) && 'preload' in part

test('every lazy page, card, settings section and calendar form of a built-in module can preload', async () => {
  const cardSettings = new Map<string, unknown>()
  for (const card of builtInModules.flatMap((module) => module.cards ?? [])) {
    if (card.settings) cardSettings.set(card.id, (await card.settings()).default.component)
  }
  const plain = builtInModules.flatMap((module) => [
    ...(module.pages ?? []).flatMap((page) =>
      [page.component, page.mobile?.component]
        .filter((part) => part !== undefined && !canPreload(part))
        .map(() => `${module.id}:${page.id}`),
    ),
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

test("preloadPage starts the cards on the page's saved board but waits only for the page", async () => {
  const pending = () => new Promise<never>(() => {})
  const shown = vi.fn<() => Promise<never>>(pending)
  const notShown = vi.fn<() => Promise<never>>(pending)
  const away = vi.fn<() => Promise<never>>(pending)
  const modules = [
    {
      id: 'demo',
      kind: 'core',
      pages: [
        {
          id: 'overview',
          scopes: ['term'],
          title: () => 'overview',
          icon: (() => null) as never,
          component: preloadable(() => Promise.resolve({ default: () => null })),
          board: 'scope',
          order: 1,
        },
      ],
      cards: [
        { id: 'term-card', scopes: ['term'], component: preloadable(shown) },
        { id: 'other-term-card', scopes: ['term'], component: preloadable(notShown) },
        { id: 'today-card', scopes: ['today'], component: preloadable(away) },
      ],
    },
  ] as unknown as ModuleManifest[]
  const queryClient = new QueryClient()
  queryClient.setQueryData(
    layoutsBoardGetOptions({ path: { scope_type: 'term', scope_id: 't1' } }).queryKey,
    { cards: [{ card_id: 'term-card' }, { card_id: 'today-card' }] } as never,
  )

  // Resolves although the term card never finishes loading.
  await preloadPage(TERM, 'overview', queryClient, { modules })
  await vi.waitFor(() => expect(shown).toHaveBeenCalledTimes(1))
  expect(notShown).not.toHaveBeenCalled()
  expect(away).not.toHaveBeenCalled()
})

test("preloadPage starts the page's data with its code", () => {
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

  void preloadPage(COURSE, 'files', queryClient, { modules })
  expect(prefetch).toHaveBeenCalledWith(COURSE, queryClient, { preload: false, modules })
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
  void preloadProgramRoute('p1', 'academics', page, new QueryClient(), {}, modules)
  expect(desktop).toHaveBeenCalledTimes(1)
  expect(phone).not.toHaveBeenCalled()

  // The desktop page's data starts with its code.
  const prefetch = vi.fn<() => void>()
  const queryClient = new QueryClient()
  void preloadProgramRoute('p1', 'academics', page, queryClient, { prefetch }, modules)
  expect(prefetch).toHaveBeenCalledWith(PROGRAM, queryClient, { preload: false, modules })

  vi.stubGlobal('window', { matchMedia: (query: string) => ({ matches: query === PHONE_QUERY }) })
  void preloadProgramRoute('p1', 'academics', preloadable(desktop), new QueryClient(), {}, modules)
  expect(phone).toHaveBeenCalledTimes(1)
  expect(desktop).toHaveBeenCalledTimes(1)
  vi.unstubAllGlobals()
})

// An event is this module's own echo when the request named its id as `origin_module`: the first
// part of the capability's name (M00 §4.7). A module listing `realtimeSkipOwn` under another id
// would never skip anything, so its id must be one of the backend's capability modules.
test('a module that skips its own echoes has the id of the backend module whose capabilities it calls', () => {
  const spec = JSON.parse(
    readFileSync(
      path.resolve(import.meta.dirname, '../../../../packages/api-client/openapi.json'),
      'utf8',
    ),
  ) as { paths: Record<string, Record<string, { operationId?: string }>> }
  const backend = new Set(
    Object.values(spec.paths)
      .flatMap((ops) => Object.values(ops))
      .map((op) => /^[a-z]+/.exec(op.operationId ?? '')?.[0]),
  )
  const skipping = [...HOST_REALTIME, ...builtInModules].filter((m) => m.realtimeSkipOwn?.length)
  expect(skipping.map((m) => m.id)).toContain('schedule')
  expect(skipping.map((m) => m.id).filter((id) => !backend.has(id))).toEqual([])
})
