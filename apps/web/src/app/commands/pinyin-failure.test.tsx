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

// A pass-through mock: the dictionary is the real `pinyin-pro`. The first import fails, as it
// does offline or when the chunk is gone after a deploy; nothing else is replaced.
const dictionary = vi.hoisted(() => ({ imports: 0 }))
vi.mock('pinyin-pro', async (importOriginal) => {
  dictionary.imports += 1
  if (dictionary.imports === 1) throw new Error('Failed to fetch dynamically imported module')
  return importOriginal()
})

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

const courses: ModuleManifest = {
  ...template,
  id: 'courses',
  kind: 'core',
  pages: [],
  commands: [],
  navigationSources: [
    {
      id: 'courses',
      useItems: () =>
        ['高等数学', 'Linear Algebra'].map((title) => ({ id: title, title, to: `/${title}` })),
    },
  ],
  assistant: {
    open: () => {},
    panel: { subscribe: () => () => {}, isOpen: () => false },
    page: { subscribe: () => () => {}, sessionId: () => null },
    Dock: ({ children }) => children,
  },
}

test('a failed dictionary load stops the waiting, and typing in the palette again retries', async () => {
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

  // The load fails: the query no longer waits, so it can be sent to Sem; the Chinese name only
  // matches by its characters.
  act(() => openCommandPalette())
  await user.type(await screen.findByRole('combobox', { name: 'Command palette' }), 'gdsx')
  expect(await screen.findByRole('option', { name: 'Sem: gdsx' })).toBeInTheDocument()
  expect(screen.queryByText('Loading…')).not.toBeInTheDocument()
  expect(screen.queryByRole('option', { name: '高等数学' })).not.toBeInTheDocument()
  expect(dictionary.imports).toBe(1)
  act(() => setPalette({ open: false, query: '' }))

  // Typing the initials again tries once more, and they find the course.
  act(() => openCommandPalette())
  await user.type(await screen.findByRole('combobox', { name: 'Command palette' }), 'gdsx')
  await waitFor(() => expect(dictionary.imports).toBe(2))
  expect(await screen.findByRole('option', { name: '高等数学' })).toBeInTheDocument()
})
