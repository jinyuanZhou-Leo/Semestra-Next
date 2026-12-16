import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import template from '@/modules/_template/manifest'
import { API, renderWithRouter, server } from '@/test-utils'
import type { ModuleManifest } from '../extensions'
import { ModuleRegistry } from '../registry'
import { openCommandPalette, setPalette } from './bus'
import { CommandCenter } from './CommandCenter'

// A pass-through mock: the dictionary is the real `pinyin-pro`. It only counts when it is first
// imported and holds the import until the test lets it through; nothing is replaced.
const dictionary = vi.hoisted(() => {
  let release = () => {}
  const arrived = new Promise<void>((resolve) => (release = resolve))
  return { imports: 0, arrived, release }
})
vi.mock('pinyin-pro', async (importOriginal) => {
  dictionary.imports += 1
  await dictionary.arrived
  return importOriginal()
})

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

let titles: string[] = []
const courses: ModuleManifest = {
  ...template,
  id: 'courses',
  kind: 'core',
  pages: [],
  commands: [],
  navigationSources: [
    {
      id: 'courses',
      useItems: () => titles.map((title) => ({ id: title, title, to: `/${title}` })),
    },
  ],
  assistant: {
    open: () => {},
    panel: { subscribe: () => () => {}, isOpen: () => false },
    page: { subscribe: () => () => {}, sessionId: () => null },
    Dock: ({ children }) => children,
  },
}

// One test: the dictionary, once in, stays for the file.
test('the dictionary loads only for Chinese entries, and a Latin query waits for it', async () => {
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

  // No Chinese name: nothing to match by pinyin, so the dictionary is not downloaded.
  titles = ['Linear Algebra']
  act(() => openCommandPalette())
  await user.type(await screen.findByRole('combobox', { name: 'Command palette' }), 'gdsx')
  expect(await screen.findByRole('option', { name: 'Sem: gdsx' })).toBeInTheDocument()
  expect(dictionary.imports).toBe(0)
  act(() => setPalette({ open: false, query: '' }))

  // A Chinese name: the dictionary loads; until it is in, the initials show the loading state
  // rather than offering to send them to Sem.
  titles = ['高等数学', 'Linear Algebra']
  act(() => openCommandPalette())
  await user.type(await screen.findByRole('combobox', { name: 'Command palette' }), 'gdsx')
  expect(await screen.findByText('Loading…')).toBeInTheDocument()
  expect(screen.queryByRole('option', { name: 'Sem: gdsx' })).not.toBeInTheDocument()
  await waitFor(() => expect(dictionary.imports).toBe(1))
  dictionary.release()
  expect(await screen.findByRole('option', { name: '高等数学' })).toBeInTheDocument()
  expect(screen.getByRole('option', { name: 'Sem: gdsx' })).toBeInTheDocument()
})
