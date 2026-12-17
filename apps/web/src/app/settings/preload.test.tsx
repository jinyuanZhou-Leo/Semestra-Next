import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { Info } from 'lucide-react'
import type { ReactElement } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { academicsHandlers, defaultWorld } from '@/modules/academics/test-data'
import { AuthProvider } from '@/modules/auth/AuthProvider'
import { API, renderWithRouter, server, user } from '@/test-utils'
import {
  type ModuleManifest,
  type SettingsGroup,
  type SettingsLevel,
  preloadable,
} from '../extensions'
import { PHONE_QUERY } from '@/app/device'
import { ModuleRegistry } from '../registry'
import { SettingsDialog } from './SettingsDialog'

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => {
  server.resetHandlers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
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

/** One section per group (account level unless named), each with its own loader to watch (and data to wait for). */
function demoModule(
  groups: SettingsGroup[],
  prefetch: Partial<Record<SettingsGroup, () => Promise<unknown>>> = {},
  levels: Partial<Record<SettingsGroup, SettingsLevel>> = {},
) {
  const loads = Object.fromEntries(
    groups.map((group) => [
      group,
      vi.fn<() => Promise<{ default: () => ReactElement }>>(() =>
        Promise.resolve({ default: () => <p>{`${group} form`}</p> }),
      ),
    ]),
  )
  const module = {
    id: 'demo',
    kind: 'core',
    name: () => 'Demo',
    icon: Info,
    settingsSections: groups.map((group, i) => ({
      id: `demo-${group}`,
      level: levels[group] ?? 'account',
      group,
      title: () => `${group} section`,
      icon: Info,
      order: i,
      component: preloadable(loads[group]!),
      prefetch: prefetch[group],
    })),
  } as unknown as ModuleManifest
  return { module, loads }
}

test('once idle, settings load the dialog and the group each level opens on', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { module, loads } = demoModule(
    ['account', 'preferences', 'general'],
    {},
    {
      general: 'program',
    },
  )
  renderWithRouter(
    <ModuleRegistry value={[module]}>
      <SettingsDialog />
    </ModuleRegistry>,
  )
  expect(loads.account).not.toHaveBeenCalled()
  // jsdom has no requestIdleCallback: the fallback delay applies.
  await act(() => vi.advanceTimersByTimeAsync(2000))
  expect(loads.account).toHaveBeenCalledTimes(1)
  expect(loads.general).toHaveBeenCalledTimes(1)
  // Only the first group; the others load when the dialog opens.
  expect(loads.preferences).not.toHaveBeenCalled()
})

test('on a phone, where settings open only at the account level, only its group loads', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === PHONE_QUERY,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { module, loads } = demoModule(['account', 'general'], {}, { general: 'program' })
  renderWithRouter(
    <ModuleRegistry value={[module]}>
      <SettingsDialog />
    </ModuleRegistry>,
  )
  await act(() => vi.advanceTimersByTimeAsync(2000))
  expect(loads.account).toHaveBeenCalledTimes(1)
  expect(loads.general).not.toHaveBeenCalled()
})

test('an open dialog loads the other groups of its level, so switching shows them at once', async () => {
  const { module, loads } = demoModule(['account', 'preferences', 'data'])
  const { router } = renderWithRouter(
    <AuthProvider>
      <ModuleRegistry value={[module]}>
        <SettingsDialog />
      </ModuleRegistry>
    </AuthProvider>,
  )
  await act(() => router.navigate({ to: '/', search: { settings: 'account' } as never }))
  expect(await screen.findByText('account form')).toBeInTheDocument()
  await waitFor(() => {
    expect(loads.preferences).toHaveBeenCalledTimes(1)
    expect(loads.data).toHaveBeenCalledTimes(1)
  })
})

test('switching groups keeps the shown group until the next one has its data', async () => {
  let release = () => {}
  const data = new Promise<void>((resolve) => {
    release = resolve
  })
  const { module } = demoModule(['account', 'preferences'], { preferences: () => data })
  const { router } = renderWithRouter(
    <AuthProvider>
      <ModuleRegistry value={[module]}>
        <SettingsDialog />
      </ModuleRegistry>
    </AuthProvider>,
  )
  await act(() => router.navigate({ to: '/', search: { settings: 'account' } as never }))
  expect(await screen.findByText('account form')).toBeInTheDocument()
  await act(() =>
    router.navigate({ to: '/', search: { settings: 'account/preferences' } as never }),
  )
  expect(screen.getByText('account form')).toBeInTheDocument()
  expect(screen.queryByText('preferences section')).not.toBeInTheDocument()
  release()
  expect(await screen.findByText('preferences form')).toBeInTheDocument()
  expect(screen.queryByText('account form')).not.toBeInTheDocument()
})

test("an open dialog loads only its own level's groups; another level's load when picked", async () => {
  // The account group shows once its data is in, by then with the Program's groups listed below.
  let release = () => {}
  const data = new Promise<void>((resolve) => {
    release = resolve
  })
  const { module, loads } = demoModule(
    ['account', 'preferences', 'general', 'tasks'],
    { account: () => data },
    { general: 'program', tasks: 'program' },
  )
  const { router } = renderWithRouter(
    <AuthProvider>
      <ModuleRegistry value={[module]}>
        <SettingsDialog />
      </ModuleRegistry>
    </AuthProvider>,
  )
  await act(() => router.navigate({ to: '/', search: { settings: 'account' } as never }))
  const tasks = await screen.findByRole('button', { name: 'Tasks' })
  release()
  expect(await screen.findByText('account form')).toBeInTheDocument()
  await waitFor(() => expect(loads.preferences).toHaveBeenCalledTimes(1))
  expect(loads.tasks).not.toHaveBeenCalled()
  // Hovering its entry starts it.
  await userEvent.hover(tasks)
  await waitFor(() => expect(loads.tasks).toHaveBeenCalledTimes(1))
})

test('a section whose code fails to load says so in its place, keeps the dialog, and retries', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { module, loads } = demoModule(['account'])
  // Offline until the retry, however often it is tried before that (idle, the opening, the render).
  loads.account!.mockRejectedValue(new Error('offline'))
  const { router } = renderWithRouter(
    <AuthProvider>
      <ModuleRegistry value={[module]}>
        <SettingsDialog />
      </ModuleRegistry>
    </AuthProvider>,
  )
  await act(() => router.navigate({ to: '/', search: { settings: 'account' } as never }))
  expect(await screen.findByText('Something went wrong here')).toBeInTheDocument()
  expect(screen.getByRole('dialog')).toHaveTextContent('account section')

  loads.account!.mockResolvedValue({ default: () => <p>account form</p> })
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByText('account form')).toBeInTheDocument()
})
