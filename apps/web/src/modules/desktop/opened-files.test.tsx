import type { ItemOut } from '@semestra/api-client'
import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { ModuleRegistry } from '@/app/registry'
import academics from '@/modules/academics/manifest'
import { closeNewTerm } from '@/modules/academics/new-term'
import { academicsHandlers, defaultWorld, type World } from '@/modules/academics/test-data'
import { useItemActions } from '@/modules/files/components/ItemActions'
import { finishImport } from '@/modules/imports/launcher'
import imports from '@/modules/imports/manifest'
import settings from '@/modules/settings/manifest'
import { routeTree } from '@/routeTree.gen'
import { API, newQueryClient, renderWithRouter, server, user } from '@/test-utils'
import { Toaster } from '@/ui/sonner'
import desktop from './manifest'
import { installApp, removeApp } from './test-app'

function serve(world: World) {
  server.use(
    http.get(`${API}/account/me`, () => HttpResponse.json(user)),
    http.get(`${API}/plugins/catalog`, () =>
      HttpResponse.json(
        { error: { code: 'common.internal', params: {}, request_id: 'r' } },
        { status: 500 },
      ),
    ),
    http.get(`${API}/layouts/nav/:kind`, () =>
      HttpResponse.json({ scope_type: 'program', order: [], hidden: [] }),
    ),
    http.get(`${API}/layouts/boards/:kind/:id`, () =>
      HttpResponse.json({
        scope_type: 'program',
        scope_id: 'p1',
        customized: false,
        updated_at: null,
        cards: [],
      }),
    ),
    http.get(`${API}/programs/p1/imports`, () =>
      HttpResponse.json({ items: [], next_cursor: null }),
    ),
    http.get(`${API}/files-usage`, () =>
      HttpResponse.json({
        used_bytes: 0,
        files_bytes: 0,
        quota_bytes: null,
        max_upload_bytes: 26_214_400,
        vector_files: 0,
      }),
    ),
    http.get(`${API}/ai/status`, () =>
      HttpResponse.json({
        items: [{ purpose: 'extraction', available: true, scope: 'user' }],
        limit: null,
      }),
    ),
    ...academicsHandlers(world),
  )
}

beforeEach(() => serve(defaultWorld()))
afterEach(() => {
  act(() => finishImport(null))
  closeNewTerm()
  removeApp()
})

async function mount(path: string) {
  const queryClient = newQueryClient()
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  render(
    <ModuleRegistry value={[settings, academics, imports, desktop]}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ModuleRegistry>,
  )
}

test('files the app was opened with wait for the page, then start an import into the course', async () => {
  const { openFiles } = installApp()
  openFiles('Outline.pdf', 'Labs.PDF')
  await mount('/p/p1/c/c1')
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByText(/^Import into APS105H1\. /)).toBeInTheDocument()
  expect(within(dialog).getByText('Outline.pdf')).toBeInTheDocument()
  expect(within(dialog).getByText('Labs.PDF')).toBeInTheDocument()
  // Nothing is read, let alone written, before the user says so.
  expect(within(dialog).getByRole('button', { name: 'Read' })).toBeEnabled()

  // Another one now has no place to go: the dialog stays as it is.
  act(() => openFiles('Other.pdf'))
  expect(await screen.findByText(/Close the open dialog first/)).toBeInTheDocument()
  expect(within(dialog).queryByText('Other.pdf')).not.toBeInTheDocument()
})

test('elsewhere they go into the term, one calendar at a time', async () => {
  const { openFiles } = installApp()
  await mount('/p/p1/terms')
  await act(async () => openFiles('timetable.ics', 'work.ics', { name: 'gone.pdf', data: null }))
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByText(/^Import into /)).toBeInTheDocument()
  expect(within(dialog).getByText('timetable.ics')).toBeInTheDocument()
  expect(within(dialog).queryByText('work.ics')).not.toBeInTheDocument()
  expect(await screen.findByText('Couldn’t read gone.pdf')).toBeInTheDocument()
  expect(await screen.findByText(/Only one calendar file/)).toBeInTheDocument()
})

test('without a term there is nothing to import into', async () => {
  serve({ ...defaultWorld(), terms: [], courses: [] })
  const { openFiles } = installApp()
  openFiles('Outline.pdf')
  await mount('/p/p1/terms')
  expect(await screen.findByText(/Create a term first/)).toBeInTheDocument()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('files that have to wait say so, and are not lost', async () => {
  server.use(http.get(`${API}/programs/p1/terms`, () => new HttpResponse(null, { status: 500 })))
  const { bridge, openFiles } = installApp()
  openFiles('Outline.pdf')
  await mount('/p/p1/terms')
  expect(await screen.findByText(/Couldn’t load your terms and courses/)).toBeInTheDocument()
  expect(await bridge.files.hasOpened()).toBe(true)
})

test('while setting up, a file waits for the end of it', async () => {
  serve({ ...defaultWorld(), programs: [], terms: [], courses: [] })
  const { bridge, openFiles } = installApp()
  await mount('/onboarding')
  await screen.findByRole('heading')
  await act(async () => openFiles('Outline.pdf'))
  expect(await screen.findByText(/Finish setting up first/)).toBeInTheDocument()
  expect(await bridge.files.hasOpened()).toBe(true)
})

test('a file opens in the default app where that is offered', async () => {
  const item = (change: Partial<ItemOut>) =>
    ({ id: 'i1', kind: 'file', mime_type: null, ...change }) as ItemOut
  function Actions({ of }: { of: ItemOut }) {
    return useItemActions(of).map((action) => (
      <button
        type="button"
        key={action.id}
        onClick={() => void action.run({ programId: 'p1', item: of })}
      >
        {of.display_name}
      </button>
    ))
  }
  const page = (
    <ModuleRegistry value={[desktop]}>
      <Actions of={item({ display_name: 'Lab 1.DOCX' })} />
      <Actions of={item({ display_name: 'Syllabus', mime_type: 'application/pdf' })} />
      <Actions of={item({ display_name: 'setup.exe' })} />
      <Actions of={item({ display_name: 'notes.pdf', kind: 'link' })} />
      <Toaster />
    </ModuleRegistry>
  )
  const { bridge } = installApp()
  const shown = renderWithRouter(page)
  await screen.findByRole('button', { name: 'Syllabus' })
  expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([
    'Lab 1.DOCX',
    'Syllabus',
  ])
  bridge.files.open.mockResolvedValue(false)
  await userEvent.click(screen.getByRole('button', { name: 'Lab 1.DOCX' }))
  expect(bridge.files.open).toHaveBeenCalledWith(expect.stringContaining('/files/i1/content'))
  expect(await screen.findByText(/Couldn’t open the file/)).toBeInTheDocument()
  shown.unmount()

  // An app from before it could, and a browser.
  for (const app of [{ ...bridge, files: undefined }, undefined]) {
    window.semestraDesktop = app
    const without = renderWithRouter(page)
    await waitFor(() => expect(screen.queryByRole('button')).not.toBeInTheDocument())
    without.unmount()
  }
})
