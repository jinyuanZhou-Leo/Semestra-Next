import { act, screen } from '@testing-library/react'
import { Bomb } from 'lucide-react'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { defineModule } from '@/app/extensions'
import template from '@/modules/_template/manifest'
import { API, renderWithRouter, server } from '@/test-utils'
import { toast } from 'sonner'
import { Toaster } from '@/ui/sonner'
import { ModuleRegistry } from '../registry'
import { openCommandPalette, setPalette, usePaletteState } from './bus'
import { CommandCenter } from './CommandCenter'

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => {
  toast.dismiss()
  server.resetHandlers()
  vi.restoreAllMocks()
})
afterAll(() => server.close())

function PaletteOpen() {
  return <p>{usePaletteState().open ? 'palette open' : 'palette closed'}</p>
}

test('a command that throws while the palette is open closes the palette, not the app', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  server.use(
    http.post(`${API}/me/ui-state\\:get`, () => HttpResponse.json({ items: {} })),
    http.get(`${API}/layouts/nav/:kind`, () =>
      HttpResponse.json({ scope_type: 'program', order: [], hidden: [] }),
    ),
  )
  const broken = { fail: true }
  const faulty = defineModule({
    id: 'faulty',
    kind: 'plugin',
    name: () => 'Faulty',
    description: () => 'Throws',
    icon: Bomb,
    commands: [
      {
        id: 'faulty.command',
        title: () => 'Faulty command',
        isAvailable: () => {
          if (broken.fail) throw new Error('a bug in a module')
          return true
        },
        run: () => undefined,
      },
    ],
  })
  renderWithRouter(
    <ModuleRegistry value={[template, faulty]}>
      <h1>Today</h1>
      <PaletteOpen />
      <CommandCenter />
      <Toaster />
    </ModuleRegistry>,
  )

  act(() => openCommandPalette())
  // Logged, closed; the page is still there.
  await vi.waitFor(() => expect(screen.getByText('palette closed')).toBeInTheDocument())
  expect(errors).toHaveBeenCalledWith(
    'on_demand_render_failed',
    expect.objectContaining({ message: 'a bug in a module' }),
  )
  expect(screen.getByRole('heading', { name: 'Today' })).toBeInTheDocument()
  expect(await screen.findByText('Something went wrong. Try again.')).toBeInTheDocument()

  // The next opening starts afresh.
  broken.fail = false
  act(() => openCommandPalette())
  expect(await screen.findByRole('combobox', { name: 'Command palette' })).toBeInTheDocument()
  expect(await screen.findByText('Faulty command')).toBeInTheDocument()
  act(() => setPalette({ open: false, query: '' }))
})
