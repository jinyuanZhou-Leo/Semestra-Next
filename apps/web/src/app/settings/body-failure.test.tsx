import { act, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Info } from 'lucide-react'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { academicsHandlers, defaultWorld } from '@/modules/academics/test-data'
import { AuthProvider } from '@/modules/auth/AuthProvider'
import { API, renderWithRouter, server, user } from '@/test-utils'
import { Toaster } from '@/ui/sonner'
import { type ModuleManifest, preloadable } from '../extensions'
import { ModuleRegistry } from '../registry'
import { SettingsDialog } from './SettingsDialog'

// The dialog's code fails to load while offline, then loads.
const body = vi.hoisted(() => ({ offline: true }))
vi.mock('./SettingsBody', async (importOriginal) => {
  if (body.offline) throw new Error('Failed to fetch dynamically imported module')
  return importOriginal()
})

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => {
  server.resetHandlers()
  vi.restoreAllMocks()
})
afterAll(() => server.close())
beforeEach(() => {
  server.use(
    http.get(`${API}/account/me`, () => HttpResponse.json(user)),
    http.get(`${API}/me/preferences`, () => HttpResponse.json({ active_program_id: null })),
    http.post(`${API}/me/ui-state\\:get`, () => HttpResponse.json({ items: {} })),
    ...academicsHandlers(defaultWorld()),
  )
})

const demo = {
  id: 'demo',
  kind: 'core',
  name: () => 'Demo',
  icon: Info,
  settingsSections: [
    {
      id: 'demo-account',
      level: 'account',
      group: 'account',
      title: () => 'Account section',
      icon: Info,
      order: 0,
      component: preloadable(async () => ({ default: () => <p>account form</p> })),
    },
  ],
} as unknown as ModuleManifest

test('settings whose code fails to load close and say so, leave the page, and open the next time', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { router } = renderWithRouter(
    <AuthProvider>
      <ModuleRegistry value={[demo]}>
        <h1>Today</h1>
        <SettingsDialog />
        <Toaster />
      </ModuleRegistry>
    </AuthProvider>,
  )

  await act(() => router.navigate({ to: '/', search: { settings: 'account' } as never }))
  expect(await screen.findByText("Couldn't open. Check your connection.")).toBeInTheDocument()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Today' })).toBeInTheDocument()

  body.offline = false
  await act(() => router.navigate({ to: '/', search: { settings: 'account' } as never }))
  expect(await screen.findByText('account form')).toBeInTheDocument()
})
