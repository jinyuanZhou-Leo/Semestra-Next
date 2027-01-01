import { useEffect } from 'react'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { File } from 'lucide-react'
import { delay, http, HttpResponse } from 'msw'
import { afterEach, expect, test, vi } from 'vitest'
import template from '@/modules/_template/manifest'
import plugins from '@/modules/plugins/manifest'
import { API, renderWithRouter, server } from '@/test-utils'
import { SidebarProvider } from '@/ui/sidebar'
import { openCommandPalette } from './commands'
import { CommandCenter } from './commands/CommandCenter'
import type { ModuleManifest, Scope, SearchProviderContribution } from './extensions'
import { Board } from './board/Board'
import { orderPages, useSaveNav } from './host/nav'
import { navOptions } from './host/nav-options'
import { PageHeader } from './host/PageHeader'
import { ScopeNav } from './host/ScopeNav'
import { StatusBar, visibleJobs } from './host/StatusBar'
import { InstalledPluginsProvider, ModuleRegistry, useModules } from './registry'

afterEach(() => {
  vi.restoreAllMocks()
})

const scope: Scope = { kind: 'term', programId: 'p1', termId: 't1' }

function board(cards: { instance_id: string; card_id: string }[]) {
  return {
    scope_type: 'term',
    scope_id: 't1',
    customized: true,
    updated_at: null,
    cards: cards.map((c, i) => ({
      ...c,
      size: 'm',
      x: (i % 2) * 2,
      y: Math.floor(i / 2),
      settings: {},
    })),
  }
}

function wideScreen() {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query: string) =>
      ({
        matches: true,
        media: query,
        onchange: null,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
        dispatchEvent: () => false,
      }) as MediaQueryList,
  )
}

test('a board edit that fails to save is rolled back', async () => {
  wideScreen()
  let saves = 0
  server.use(
    http.get(`${API}/storage/usage`, () =>
      HttpResponse.json({ used_bytes: 0, quota_bytes: 1, by_module: {} }),
    ),
    http.get(`${API}/layouts/boards/term/t1`, () =>
      HttpResponse.json(board([{ instance_id: 'c1', card_id: 'template.storage' }])),
    ),
    http.put(`${API}/layouts/boards/term/t1`, () => {
      saves += 1
      return HttpResponse.json(
        { error: { code: 'common.internal', params: {}, request_id: 'r' } },
        { status: 500 },
      )
    }),
  )
  renderWithRouter(
    <ModuleRegistry value={[template]}>
      <Board scope={scope} board="scope" />
    </ModuleRegistry>,
  )
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Edit cards' }))
  await user.click(screen.getByRole('region', { name: 'Storage' }))
  await user.click(screen.getByRole('button', { name: 'Remove' }))
  await user.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Remove' }),
  )
  expect(screen.queryByRole('region', { name: 'Storage' })).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Done' }))
  await waitFor(() => expect(saves).toBe(1))
  expect(await screen.findByRole('region', { name: 'Storage' })).toBeInTheDocument()
})

test('an edit still open is saved when the page is hidden, and editing goes on', async () => {
  wideScreen()
  const saves: { cards: string[]; answer: () => void }[] = []
  const realFetch = globalThis.fetch
  const keepalives: boolean[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    if (input instanceof Request && input.method === 'PUT') keepalives.push(input.keepalive)
    return realFetch.call(globalThis, input, init)
  })
  server.use(
    http.get(`${API}/storage/usage`, () =>
      HttpResponse.json({ used_bytes: 0, quota_bytes: 1, by_module: {} }),
    ),
    http.get(`${API}/layouts/boards/term/t1`, () =>
      HttpResponse.json(board([{ instance_id: 'c1', card_id: 'template.storage' }])),
    ),
    http.put(`${API}/layouts/boards/term/t1`, async ({ request }) => {
      const body = (await request.json()) as { cards: { instance_id: string }[] }
      await new Promise<void>((answer) =>
        saves.push({ cards: body.cards.map((c) => c.instance_id), answer }),
      )
      return HttpResponse.json(board([]))
    }),
  )
  const { queryClient } = renderWithRouter(
    <ModuleRegistry value={[template]}>
      <Board scope={scope} board="scope" />
    </ModuleRegistry>,
  )
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Edit cards' }))
  await user.click(screen.getByRole('region', { name: 'Storage' }))
  await user.click(screen.getByRole('button', { name: 'Remove' }))
  await user.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Remove' }),
  )

  act(() => void window.dispatchEvent(new Event('pagehide')))
  // The desktop app waits for the mutations on their way before it closes.
  expect(queryClient.isMutating()).toBe(1)
  await waitFor(() => expect(saves).toHaveLength(1))
  expect(saves[0]!.cards).toEqual([])
  expect(keepalives).toEqual([true])

  // The page lives on: editing goes on, and "Done" has nothing new to send.
  await user.click(screen.getByRole('button', { name: 'Done' }))
  expect(queryClient.isMutating()).toBe(1)
  act(() => saves[0]!.answer())
  await waitFor(() => expect(queryClient.isMutating()).toBe(0))
  expect(saves).toHaveLength(1)
})

test('board saves reach the server one at a time, in the order made', async () => {
  wideScreen()
  const saves: { cards: string[]; answer: () => void }[] = []
  const cards = [
    { instance_id: 'c1', card_id: 'template.storage' },
    { instance_id: 'c2', card_id: 'template.storage' },
  ]
  server.use(
    http.get(`${API}/storage/usage`, () =>
      HttpResponse.json({ used_bytes: 0, quota_bytes: 1, by_module: {} }),
    ),
    http.get(`${API}/layouts/boards/term/t1`, () => HttpResponse.json(board(cards))),
    http.put(`${API}/layouts/boards/term/t1`, async ({ request }) => {
      const body = (await request.json()) as { cards: { instance_id: string }[] }
      const ids = body.cards.map((c) => c.instance_id)
      await new Promise<void>((answer) => saves.push({ cards: ids, answer }))
      return HttpResponse.json(board(cards.filter((c) => ids.includes(c.instance_id))))
    }),
  )
  const { queryClient } = renderWithRouter(
    <ModuleRegistry value={[template]}>
      <Board scope={scope} board="scope" />
    </ModuleRegistry>,
  )
  const user = userEvent.setup()
  const removeFirst = async () => {
    await user.click(screen.getAllByRole('region', { name: 'Storage' })[0]!)
    await user.click(screen.getByRole('button', { name: 'Remove' }))
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Remove' }),
    )
  }
  await user.click(await screen.findByRole('button', { name: 'Edit cards' }))
  await removeFirst()
  act(() => void window.dispatchEvent(new Event('pagehide')))
  await removeFirst()
  await user.click(screen.getByRole('button', { name: 'Done' }))
  await waitFor(() => expect(saves).toHaveLength(1))
  await delay(20)
  expect(saves).toHaveLength(1)

  act(() => saves[0]!.answer())
  await waitFor(() => expect(saves).toHaveLength(2))
  expect(saves.map((s) => s.cards)).toEqual([['c2'], []])
  // The first answer does not bring back what the second save removed.
  expect(screen.queryByRole('region', { name: 'Storage' })).not.toBeInTheDocument()
  act(() => saves[1]!.answer())
  await waitFor(() => expect(queryClient.isMutating()).toBe(0))
})

test('a single-instance card removed while editing comes back when added again', async () => {
  wideScreen()
  let adds = 0
  server.use(
    http.get(`${API}/storage/usage`, () =>
      HttpResponse.json({ used_bytes: 0, quota_bytes: 1, by_module: {} }),
    ),
    http.get(`${API}/layouts/boards/term/t1`, () =>
      HttpResponse.json(board([{ instance_id: 'c1', card_id: 'template.storage' }])),
    ),
    http.post(`${API}/layouts/boards/term/t1/cards`, () => {
      adds += 1
      return HttpResponse.json(
        { error: { code: 'layouts.card_not_multiple', params: {}, request_id: 'r' } },
        { status: 422 },
      )
    }),
  )
  renderWithRouter(
    <ModuleRegistry value={[template]}>
      <Board scope={scope} board="scope" />
    </ModuleRegistry>,
  )
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Edit cards' }))
  await user.click(screen.getByRole('region', { name: 'Storage' }))
  await user.click(screen.getByRole('button', { name: 'Remove' }))
  await user.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Remove' }),
  )
  await user.click(screen.getByRole('button', { name: 'Add card' }))
  await user.click(await screen.findByRole('button', { name: 'Storage' }))
  await user.click(screen.getByRole('button', { name: /^Add$/ }))
  // The same instance is back (in its old spot, so "Done" has nothing to save).
  expect(await screen.findByRole('region', { name: 'Storage' })).toBeInTheDocument()
  expect(adds).toBe(0)
})

test('a single-instance card already on the board cannot be added again', async () => {
  wideScreen()
  let adds = 0
  server.use(
    http.get(`${API}/storage/usage`, () =>
      HttpResponse.json({ used_bytes: 0, quota_bytes: 1, by_module: {} }),
    ),
    http.get(`${API}/layouts/boards/term/t1`, () =>
      HttpResponse.json(board([{ instance_id: 'c1', card_id: 'template.storage' }])),
    ),
    http.post(`${API}/layouts/boards/term/t1/cards`, () => {
      adds += 1
      return HttpResponse.json({})
    }),
  )
  renderWithRouter(
    <ModuleRegistry value={[template]}>
      <Board scope={scope} board="scope" />
    </ModuleRegistry>,
  )
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Edit cards' }))
  await user.click(screen.getByRole('button', { name: 'Add card' }))
  await user.click(await screen.findByRole('button', { name: /^Storage/ }))
  expect(screen.getByRole('button', { name: 'Already on this page' })).toBeDisabled()
  await user.dblClick(screen.getByRole('button', { name: /^Storage/ }))
  expect(screen.getByRole('dialog', { name: 'Add card' })).toBeInTheDocument()
  expect(adds).toBe(0)
})
test('a card is added at the size chosen in "Add card"', async () => {
  wideScreen()
  const sizes: unknown[] = []
  server.use(
    http.get(`${API}/storage/usage`, () =>
      HttpResponse.json({ used_bytes: 0, quota_bytes: 1, by_module: {} }),
    ),
    http.get(`${API}/layouts/boards/term/t1`, () => HttpResponse.json(board([]))),
    http.post(`${API}/layouts/boards/term/t1/cards`, async ({ request }) => {
      const body = (await request.json()) as { card_id: string; size: string }
      sizes.push(body.size)
      return HttpResponse.json({
        instance_id: 'c2',
        card_id: body.card_id,
        size: body.size,
        x: 0,
        y: 0,
        settings: {},
      })
    }),
  )
  renderWithRouter(
    <ModuleRegistry value={[template]}>
      <Board scope={scope} board="scope" />
    </ModuleRegistry>,
  )
  const user = userEvent.setup()
  await user.click((await screen.findAllByRole('button', { name: 'Edit cards' }))[0]!)
  await user.click(screen.getByRole('button', { name: 'Add card' }))
  await user.click(await screen.findByRole('button', { name: 'Storage' }))
  // Shown at its default size (M); switch to S before adding.
  await user.click(screen.getByRole('button', { name: 'S' }))
  await user.click(screen.getByRole('button', { name: /^Add$/ }))
  await waitFor(() => expect(sizes).toEqual(['s']))
})

test('"Add card" draws the card live at every size, from one request', async () => {
  wideScreen()
  // jsdom lays nothing out: give what is measured a size, once per element.
  const measured = new WeakSet<Element>()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        if (measured.has(target)) return
        measured.add(target)
        const entry = { target, contentRect: DOMRect.fromRect({ width: 800, height: 500 }) }
        queueMicrotask(() =>
          this.callback([entry as ResizeObserverEntry], this as unknown as ResizeObserver),
        )
      }
      unobserve() {}
      disconnect() {}
    },
  )
  let reads = 0
  server.use(
    http.get(`${API}/storage/usage`, () => {
      reads += 1
      return HttpResponse.json({ used_bytes: 0, quota_bytes: 0, by_module: {} })
    }),
    http.get(`${API}/layouts/boards/term/t1`, () => HttpResponse.json(board([]))),
  )
  renderWithRouter(
    <ModuleRegistry value={[template]}>
      <Board scope={scope} board="scope" />
    </ModuleRegistry>,
  )
  const user = userEvent.setup()
  await user.click((await screen.findAllByRole('button', { name: 'Edit cards' }))[0]!)
  await user.click(screen.getByRole('button', { name: 'Add card' }))
  await user.click(await screen.findByRole('button', { name: 'Storage' }))
  const dialog = screen.getByRole('dialog')
  // Both sizes (S and M) show the card itself, not a placeholder.
  await waitFor(() => expect(within(dialog).getAllByTestId('storage-usage')).toHaveLength(2))
  expect(reads).toBe(1)
  vi.unstubAllGlobals()
})

test('a selected card shows its toolbar; narrow boards cannot drag or resize by the corner', async () => {
  server.use(
    http.get(`${API}/storage/usage`, () =>
      HttpResponse.json({ used_bytes: 0, quota_bytes: 1, by_module: {} }),
    ),
    http.get(`${API}/layouts/boards/term/t1`, () =>
      HttpResponse.json(board([{ instance_id: 'c1', card_id: 'template.storage' }])),
    ),
  )
  renderWithRouter(
    <ModuleRegistry value={[template]}>
      <Board scope={scope} board="scope" />
    </ModuleRegistry>,
  )
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Edit cards' }))
  // The content stays visible but cannot be used while editing.
  expect(screen.getByText('0 byte of 1 byte used')).toBeVisible()
  expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()
  await user.click(screen.getByRole('region', { name: 'Storage' }))
  const toolbar = screen.getByRole('toolbar', { name: 'Options for Storage' })
  expect(within(toolbar).getByRole('button', { name: 'Remove' })).toBeInTheDocument()
  // jsdom lays nothing out, so the board is one column wide.
  expect(document.querySelector('.board-resize-handle')).toBeNull()
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()
})

test('a board cannot be edited before the installed plugins are known', async () => {
  server.use(
    http.get(`${API}/plugins/catalog`, async () => {
      await delay('infinite')
      return HttpResponse.json({ items: [] })
    }),
    http.get(`${API}/storage/usage`, () =>
      HttpResponse.json({ used_bytes: 0, quota_bytes: 1, by_module: {} }),
    ),
    http.get(`${API}/layouts/boards/term/t1`, () =>
      HttpResponse.json(board([{ instance_id: 'c1', card_id: 'template.storage' }])),
    ),
  )
  renderWithRouter(
    <ModuleRegistry value={[plugins, template]}>
      <InstalledPluginsProvider>
        <Board scope={scope} board="scope" />
      </InstalledPluginsProvider>
    </ModuleRegistry>,
  )
  const buttons = await screen.findAllByRole('button', { name: 'Edit cards' })
  for (const button of buttons) expect(button).toBeDisabled()
})

test('a board cannot be edited while it is refetched', async () => {
  let loads = 0
  server.use(
    http.get(`${API}/storage/usage`, () =>
      HttpResponse.json({ used_bytes: 0, quota_bytes: 1, by_module: {} }),
    ),
    http.get(`${API}/layouts/boards/term/t1`, async () => {
      loads += 1
      if (loads > 1) await delay('infinite')
      return HttpResponse.json(board([{ instance_id: 'c1', card_id: 'template.storage' }]))
    }),
  )
  const { queryClient } = renderWithRouter(
    <ModuleRegistry value={[template]}>
      <Board scope={scope} board="scope" />
    </ModuleRegistry>,
  )
  const edit = await screen.findByRole('button', { name: 'Edit cards' })
  expect(edit).toBeEnabled()
  // A reinstalled plugin invalidates the board; its cards are missing until the refetch ends.
  act(() => void queryClient.invalidateQueries())
  await waitFor(() => expect(screen.getByRole('button', { name: 'Edit cards' })).toBeDisabled())
})

test('with a page header, "Edit cards" is an icon button there and the edit controls take the place of its buttons and subtitle', async () => {
  server.use(
    http.get(`${API}/storage/usage`, () =>
      HttpResponse.json({ used_bytes: 0, quota_bytes: 1, by_module: {} }),
    ),
    http.get(`${API}/layouts/boards/term/t1`, () =>
      HttpResponse.json(board([{ instance_id: 'c1', card_id: 'template.storage' }])),
    ),
  )
  renderWithRouter(
    <ModuleRegistry value={[template]}>
      <PageHeader title="Fall 2026" subtitle="Sep 2 – Dec 4" />
      <Board scope={scope} board="scope" />
    </ModuleRegistry>,
  )
  const user = userEvent.setup()
  const edit = await screen.findByRole('button', { name: 'Edit cards' })
  expect(screen.getAllByRole('button', { name: 'Edit cards' })).toHaveLength(1)
  expect(screen.getByText('Sep 2 – Dec 4')).toBeInTheDocument()
  await waitFor(() => expect(edit).toBeEnabled())
  await user.click(edit)
  expect(await screen.findByRole('button', { name: 'Done' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Add card' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Edit cards' })).not.toBeInTheDocument()
  expect(screen.queryByText('Sep 2 – Dec 4')).not.toBeInTheDocument()
  expect(screen.getByRole('heading', { level: 1, name: 'Fall 2026' })).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Done' }))
  expect(await screen.findByText('Sep 2 – Dec 4')).toBeInTheDocument()
})

test('tabs follow the saved order and leave hidden pages out', async () => {
  const second = {
    ...template,
    id: 'second',
    pages: [{ ...template.pages[0], id: 'second', title: () => 'Second page', order: 2000 }],
  } satisfies ModuleManifest
  server.use(
    http.get(`${API}/layouts/nav/term`, () =>
      HttpResponse.json({ scope_type: 'term', order: ['second'], hidden: ['template'] }),
    ),
  )
  renderWithRouter(
    <ModuleRegistry value={[template, second]}>
      <ScopeNav scope={scope} />
    </ModuleRegistry>,
  )
  expect(await screen.findByRole('link', { name: 'Second page' })).toBeInTheDocument()
  await waitFor(() =>
    expect(screen.queryByRole('link', { name: 'Background tasks' })).not.toBeInTheDocument(),
  )
  expect(orderPages([{ id: 'a' }, { id: 'b' }, { id: 'c' }], { order: ['c', 'a'] })).toEqual([
    { id: 'c' },
    { id: 'a' },
    { id: 'b' },
  ])
})

test('hiding a page from Manage pages saves it for the scope type', async () => {
  let saved: unknown = null
  server.use(
    http.get(`${API}/layouts/nav/term`, () =>
      HttpResponse.json({ scope_type: 'term', order: [], hidden: [] }),
    ),
    http.put(`${API}/layouts/nav/term`, async ({ request }) => {
      saved = await request.json()
      return HttpResponse.json({ scope_type: 'term', ...(saved as object) })
    }),
  )
  renderWithRouter(
    <ModuleRegistry value={[template]}>
      <ScopeNav scope={scope} />
    </ModuleRegistry>,
  )
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Manage pages' }))
  const dialog = await screen.findByRole('dialog', { name: 'Manage pages' })
  await user.click(within(dialog).getByRole('switch', { name: 'Show Background tasks' }))
  await waitFor(() => expect(saved).toEqual({ order: ['template'], hidden: ['template'] }))
})

test('a saved nav order is in the cache before the save reaches the server', async () => {
  let release!: () => void
  const saving = { promise: new Promise<void>((r) => (release = r)), resolve: () => release() }
  server.use(
    http.get(`${API}/layouts/nav/term`, () =>
      HttpResponse.json({ scope_type: 'term', order: ['a', 'b'], hidden: [] }),
    ),
    http.put(`${API}/layouts/nav/term`, async ({ request }) => {
      await saving.promise
      return HttpResponse.json({ scope_type: 'term', ...((await request.json()) as object) })
    }),
  )
  const handle: { save?: ReturnType<typeof useSaveNav> } = {}
  function Saver() {
    const save = useSaveNav('term')
    useEffect(() => {
      handle.save = save
    })
    return null
  }
  const { queryClient } = renderWithRouter(<Saver />)
  await queryClient.ensureQueryData(navOptions('term'))
  // No await in between: tabs reading the cache must follow in the same event as the drop.
  let done: Promise<unknown> | undefined
  act(() => {
    done = handle.save!({ order: ['b', 'a'], hidden: [] })
  })
  expect(queryClient.getQueryData<{ order: string[] }>(navOptions('term').queryKey)?.order).toEqual(
    ['b', 'a'],
  )
  saving.resolve()
  await done
})

test('a page change made before the stored nav loads keeps the ids it does not show', async () => {
  let saved: unknown = null
  server.use(
    http.get(`${API}/layouts/nav/term`, () =>
      HttpResponse.json({ scope_type: 'term', order: ['gone', 'template'], hidden: ['gone'] }),
    ),
    http.put(`${API}/layouts/nav/term`, async ({ request }) => {
      saved = await request.json()
      return HttpResponse.json({ scope_type: 'term', ...(saved as object) })
    }),
  )
  function Saver() {
    const save = useSaveNav('term')
    return (
      <button
        type="button"
        onClick={() => void save({ order: ['template'], hidden: ['template'] })}
      >
        Save
      </button>
    )
  }
  renderWithRouter(<Saver />)
  await userEvent.setup().click(await screen.findByRole('button', { name: 'Save' }))
  await waitFor(() =>
    expect(saved).toEqual({ order: ['template', 'gone'], hidden: ['template', 'gone'] }),
  )
})

test('the palette ranks courses by pinyin initials and lists only actions after /', async () => {
  const courses: ModuleManifest = {
    ...template,
    id: 'courses',
    kind: 'core',
    pages: [],
    commands: [],
    navigationSources: [
      {
        id: 'courses',
        useItems: () => [
          { id: 'c1', title: '高等数学', to: '/c1' },
          { id: 'c2', title: 'Linear Algebra', to: '/c2' },
        ],
      },
    ],
  }
  server.use(
    http.post(`${API}/me/ui-state\\:get`, () => HttpResponse.json({ items: {} })),
    http.put(`${API}/me/ui-state/:key`, () => HttpResponse.json({ ok: true })),
    http.get(`${API}/layouts/nav/:kind`, () =>
      HttpResponse.json({ scope_type: 'program', order: [], hidden: [] }),
    ),
  )
  renderWithRouter(
    <ModuleRegistry value={[template, courses]}>
      <CommandCenter />
    </ModuleRegistry>,
  )
  const user = userEvent.setup()
  act(() => openCommandPalette())
  const input = await screen.findByRole('combobox', { name: 'Command palette' })
  await user.type(input, 'gdsx')
  expect(await screen.findByRole('option', { name: '高等数学' })).toBeInTheDocument()
  expect(screen.queryByRole('option', { name: 'Linear Algebra' })).not.toBeInTheDocument()
  await user.clear(input)
  await user.type(input, '/')
  expect(await screen.findByRole('option', { name: 'Go to home' })).toBeInTheDocument()
  expect(screen.queryByRole('option', { name: '高等数学' })).not.toBeInTheDocument()
})

const ask = vi.fn<(ctx: unknown, question?: string) => void>()

/** A provider that answers after `ms` with one result per title, each going to `/<title>`. */
function provider(id: string, order: number, ms: number, titles: string[]) {
  return {
    id,
    title: () => id,
    icon: File,
    order,
    search: async () => {
      await delay(ms)
      return titles.map((title) => ({ id: title, title, to: `/${title}` }))
    },
  }
}

async function searchPalette(providers: SearchProviderContribution[]) {
  const searching: ModuleManifest = {
    ...template,
    id: 'searching',
    kind: 'core',
    pages: [],
    commands: [],
    searchProviders: providers,
    assistant: {
      open: ask,
      panel: { subscribe: () => () => {}, isOpen: () => false },
      page: { subscribe: () => () => {}, sessionId: () => null },
      Dock: ({ children }) => children,
    },
  }
  server.use(
    http.post(`${API}/me/ui-state\\:get`, () => HttpResponse.json({ items: {} })),
    http.put(`${API}/me/ui-state/:key`, () => HttpResponse.json({ ok: true })),
    http.get(`${API}/layouts/nav/:kind`, () =>
      HttpResponse.json({ scope_type: 'program', order: [], hidden: [] }),
    ),
  )
  const { router } = renderWithRouter(
    <ModuleRegistry value={[template, searching]}>
      <CommandCenter />
    </ModuleRegistry>,
  )
  const user = userEvent.setup()
  act(() => openCommandPalette())
  await user.type(await screen.findByRole('combobox', { name: 'Command palette' }), 'lab')
  return { router, user }
}

test('search results come in a group per provider and Enter opens the first one', async () => {
  const { router, user } = await searchPalette([
    provider('Files', 30, 50, ['lab3.pdf']),
    provider('Tasks', 10, 50, ['lab3']),
  ])
  const tasks = await screen.findByRole('group', { name: 'Tasks' })
  expect(within(tasks).getByRole('option', { name: 'lab3' })).toBeInTheDocument()
  const files = await screen.findByRole('group', { name: 'Files' })
  expect(tasks.compareDocumentPosition(files) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  // "Ask Sem" was the only line before the results came; the best match is chosen now.
  await user.keyboard('{Enter}')
  await waitFor(() => expect(router.state.location.pathname).toBe('/lab3'))
  expect(ask).not.toHaveBeenCalled()
})

test('a new query keeps the old results on screen, and Enter opens a fresh one, not an old one', async () => {
  // The provider answers "lab" at once and holds the answer to "lab3" until the test lets go.
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  const asked: string[] = []
  const heldProvider = {
    id: 'Tasks',
    title: () => 'Tasks',
    icon: File,
    order: 10,
    search: async (query: string) => {
      asked.push(query)
      if (query === 'lab3') {
        await held
        return [{ id: 'fresh', title: 'lab3 report', to: '/fresh' }]
      }
      return [{ id: 'old', title: 'lab old', to: '/old' }]
    },
  }
  const { router, user } = await searchPalette([heldProvider])
  expect(await screen.findByRole('option', { name: 'lab old' })).toBeInTheDocument()
  await user.type(screen.getByRole('combobox', { name: 'Command palette' }), '3')
  // Past the debounce the request for "lab3" is out, and still the old line is there.
  await waitFor(() => expect(asked).toContain('lab3'))
  expect(screen.getByRole('option', { name: 'lab old' })).toBeInTheDocument()
  // The old line is not what Enter opens: the first line is chosen among current results only.
  expect(screen.getByRole('option', { name: 'lab old' })).not.toHaveAttribute(
    'aria-selected',
    'true',
  )
  release()
  expect(await screen.findByRole('option', { name: 'lab3 report' })).toBeInTheDocument()
  expect(screen.queryByRole('option', { name: 'lab old' })).not.toBeInTheDocument()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(router.state.location.pathname).toBe('/fresh'))
})

test('while the debounce holds a new query back the lines stay selectable, and Enter opens the first', async () => {
  const { router, user } = await searchPalette([provider('Tasks', 10, 0, ['old'])])
  const line = await screen.findByRole('option', { name: 'old' })
  // Typed on, Enter pressed before the search for the longer text has even started.
  await user.type(screen.getByRole('combobox', { name: 'Command palette' }), '3{Enter}')
  expect(line).not.toHaveAttribute('aria-disabled', 'true')
  await waitFor(() => expect(router.state.location.pathname).toBe('/old'))
  expect(ask).not.toHaveBeenCalled()
})

test('a line picked with the arrow keys stays picked when more results arrive above it', async () => {
  const { router, user } = await searchPalette([
    provider('Tasks', 10, 300, ['lab1']),
    provider('Files', 30, 0, ['lab2.pdf', 'lab3.pdf']),
  ])
  await screen.findByRole('option', { name: 'lab2.pdf' })
  await user.keyboard('{ArrowDown}')
  await screen.findByRole('group', { name: 'Tasks' })
  await user.keyboard('{Enter}')
  await waitFor(() => expect(router.state.location.pathname).toBe('/lab3.pdf'))
})

test('plugins appear once the catalog says they are installed', async () => {
  let installed = false
  server.use(
    http.get(`${API}/plugins/catalog`, () =>
      HttpResponse.json({
        items: [
          {
            id: 'template',
            kind: 'plugin',
            name_key: 'template_name',
            description_key: 'template_description',
            summary: '',
            version: '1.0.0',
            author: 'Semestra',
            default_installed: false,
            installed,
            installed_at: null,
            provides: { pages: [], cards: [], capabilities: [] },
          },
        ],
      }),
    ),
  )
  function Ids() {
    return (
      <p>
        {useModules()
          .map((module) => module.id)
          .join(',')}
      </p>
    )
  }
  const { queryClient } = renderWithRouter(
    <ModuleRegistry value={[plugins, template]}>
      <InstalledPluginsProvider>
        <Ids />
      </InstalledPluginsProvider>
    </ModuleRegistry>,
  )
  expect(await screen.findByText('plugins')).toBeInTheDocument()
  installed = true
  await queryClient.invalidateQueries()
  expect(await screen.findByText('plugins,template')).toBeInTheDocument()
})

test('the status bar keeps running jobs, recent successes and unseen failures', () => {
  const now = Date.parse('2026-01-01T00:00:30Z')
  const job = (id: string, status: string, finished: string | null) =>
    ({ id, status, finished_at: finished }) as Parameters<typeof visibleJobs>[0][number]
  const jobs = [
    job('run', 'running', null),
    job('done-now', 'succeeded', '2026-01-01T00:00:20Z'),
    job('done-old', 'succeeded', '2026-01-01T00:00:01Z'),
    job('failed', 'failed', '2026-01-01T00:00:05Z'),
    job('failed-seen', 'failed', '2026-01-01T00:00:05Z'),
    job('cancelled', 'cancelled', '2026-01-01T00:00:09Z'),
  ]
  expect(visibleJobs(jobs, ['failed-seen'], now).map((j) => j.id)).toEqual([
    'run',
    'done-now',
    'failed',
  ])
})

test('several jobs that just succeeded read as done, not failed', async () => {
  const done = (id: string) => ({
    id,
    kind: 'files.parse',
    status: 'succeeded',
    progress: 100,
    step: null,
    step_current: null,
    step_total: null,
    result: null,
    error_code: null,
    error_params: {},
    attempts: 1,
    max_attempts: 1,
    cancel_requested: false,
    created_at: new Date().toISOString(),
    started_at: new Date().toISOString(),
    finished_at: new Date().toISOString(),
  })
  server.use(
    http.get(`${API}/jobs`, () =>
      HttpResponse.json({ items: [done('j2'), done('j1')], next_cursor: null }),
    ),
    http.post(`${API}/me/ui-state\\:get`, () => HttpResponse.json({ items: {} })),
  )
  renderWithRouter(
    <ModuleRegistry value={[]}>
      <SidebarProvider>
        <StatusBar />
      </SidebarProvider>
    </ModuleRegistry>,
  )
  expect(await screen.findByRole('button', { name: '2 done' })).toBeInTheDocument()
})

test('a failed job stays listed while its list is open and goes once it closes', async () => {
  const failed = {
    id: 'j1',
    kind: 'files.parse',
    status: 'failed',
    progress: 30,
    step: null,
    step_current: null,
    step_total: null,
    result: null,
    error_code: 'common.internal',
    error_params: {},
    attempts: 1,
    max_attempts: 1,
    cancel_requested: false,
    created_at: new Date().toISOString(),
    started_at: new Date().toISOString(),
    finished_at: new Date().toISOString(),
  }
  server.use(
    http.get(`${API}/jobs`, () => HttpResponse.json({ items: [failed], next_cursor: null })),
    http.get(`${API}/jobs/j1`, () => HttpResponse.json(failed)),
    http.post(`${API}/me/ui-state\\:get`, () => HttpResponse.json({ items: {} })),
    http.put(`${API}/me/ui-state/:key`, () => HttpResponse.json({ ok: true })),
  )
  renderWithRouter(
    <ModuleRegistry value={[]}>
      <SidebarProvider>
        <StatusBar />
      </SidebarProvider>
    </ModuleRegistry>,
  )
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: /failed/ }))
  expect(await screen.findByText('Background activity')).toBeInTheDocument()
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(screen.getByText('Background activity')).toBeInTheDocument()
  await user.keyboard('{Escape}')
  // The bar holds still while the pointer is over it; once it leaves, the line closes.
  await user.unhover(screen.getByRole('list', { name: 'In progress' }))
  await waitFor(() =>
    expect(document.querySelector('[data-status-line="jobs"]')).toHaveAttribute(
      'data-shown',
      'false',
    ),
  )
})

test('a failed job says why with the values of its error', async () => {
  const failed = {
    id: 'j1',
    kind: 'files.parse',
    status: 'failed',
    progress: 30,
    step: null,
    step_current: null,
    step_total: null,
    result: null,
    error_code: 'ai.model_not_found',
    error_params: { model: 'gpt-nope' },
    attempts: 1,
    max_attempts: 1,
    cancel_requested: false,
    created_at: new Date().toISOString(),
    started_at: new Date().toISOString(),
    finished_at: new Date().toISOString(),
  }
  server.use(
    http.get(`${API}/jobs`, () => HttpResponse.json({ items: [failed], next_cursor: null })),
    http.get(`${API}/jobs/j1`, () => HttpResponse.json(failed)),
    http.post(`${API}/me/ui-state\\:get`, () => HttpResponse.json({ items: {} })),
    http.put(`${API}/me/ui-state/:key`, () => HttpResponse.json({ ok: true })),
  )
  renderWithRouter(
    <ModuleRegistry value={[]}>
      <SidebarProvider>
        <StatusBar />
      </SidebarProvider>
    </ModuleRegistry>,
  )
  await userEvent.click(await screen.findByRole('button', { name: /failed|gpt-nope/ }))
  expect(await screen.findAllByText(/gpt-nope/)).not.toHaveLength(0)
  expect(screen.queryByText(/undefined/)).not.toBeInTheDocument()
})
