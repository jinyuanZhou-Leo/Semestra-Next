import { act, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import template from '@/modules/_template/manifest'
import { API, renderWithRouter, server } from '@/test-utils'
import { Toaster } from '@/ui/sonner'
import { ModuleRegistry } from '../registry'
import { openCommandPalette, usePaletteState } from './bus'
import { CommandCenter } from './CommandCenter'

// The palette's code fails to load the first time (offline, a flaky network), then loads.
const palette = vi.hoisted(() => ({ imports: 0 }))
vi.mock('./CommandPalette', async (importOriginal) => {
  palette.imports += 1
  if (palette.imports === 1) throw new Error('Failed to fetch dynamically imported module')
  return importOriginal()
})

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => {
  server.resetHandlers()
  vi.restoreAllMocks()
})
afterAll(() => server.close())

function PaletteOpen() {
  return <p>{usePaletteState().open ? 'palette open' : 'palette closed'}</p>
}

test('a palette whose code fails to load leaves the page, says so, and opens the next time', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  server.use(
    http.post(`${API}/me/ui-state\\:get`, () => HttpResponse.json({ items: {} })),
    http.get(`${API}/layouts/nav/:kind`, () =>
      HttpResponse.json({ scope_type: 'program', order: [], hidden: [] }),
    ),
  )
  renderWithRouter(
    <ModuleRegistry value={[template]}>
      <h1>Today</h1>
      <PaletteOpen />
      <CommandCenter />
      <Toaster />
    </ModuleRegistry>,
  )

  act(() => openCommandPalette())
  expect(await screen.findByText("Couldn't open. Check your connection.")).toBeInTheDocument()
  expect(screen.getByText('palette closed')).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Today' })).toBeInTheDocument()

  act(() => openCommandPalette())
  expect(await screen.findByRole('combobox', { name: 'Command palette' })).toBeInTheDocument()
  await waitFor(() => expect(palette.imports).toBe(2))
})
