import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Info } from 'lucide-react'
import type { ReactElement } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { academicsHandlers, defaultWorld } from '@/modules/academics/test-data'
import { AuthProvider } from '@/modules/auth/AuthProvider'
import userEvent from '@testing-library/user-event'
import { API, renderWithRouter, server, user } from '@/test-utils'
import {
  type ModuleManifest,
  type SettingsGroup,
  type SettingsLevel,
  preloadable,
} from '../extensions'
import { PHONE_QUERY } from '../mobile/phone'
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

test('search waits for every section of the level, then shows the results at once', async () => {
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
  await userEvent.type(screen.getByRole('searchbox'), 'form')
  // The last group's data is not in: a spinner, not a half-filled result.
  expect(screen.queryByText('account form')).not.toBeInTheDocument()
  expect(screen.getByRole('status')).toBeInTheDocument()
  release()
  expect(await screen.findByText('preferences form')).toBeInTheDocument()
  expect(screen.getByText('account form')).toBeInTheDocument()
})

test('search does not wait longer than a second for a section whose data never arrives', async () => {
  const { module } = demoModule(['account', 'preferences'], {
    preferences: () => new Promise<void>(() => {}),
  })
  const { router } = renderWithRouter(
    <AuthProvider>
      <ModuleRegistry value={[module]}>
        <SettingsDialog />
      </ModuleRegistry>
    </AuthProvider>,
  )
  await act(() => router.navigate({ to: '/', search: { settings: 'account' } as never }))
  expect(await screen.findByText('account form')).toBeInTheDocument()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'form' } })
  expect(screen.getByRole('status')).toBeInTheDocument()
  await act(() => vi.advanceTimersByTimeAsync(1100))
  expect(screen.getByText('account form')).toBeInTheDocument()
  expect(screen.getByText('preferences form')).toBeInTheDocument()
})
