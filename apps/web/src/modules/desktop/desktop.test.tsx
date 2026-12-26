import { act, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, expect, onTestFinished, test } from 'vitest'
import { SettingsSections } from '@/app/settings/SettingsSections'
import { ModuleRegistry, useAllSettingsSections } from '@/app/registry'
import { AuthContext } from '@/modules/auth/useAuth'
import notifications from '@/modules/notifications/manifest'
import { enableDevice, syncDevice, useDeviceState } from '@/modules/notifications/push'
import { API, renderWithRouter, server, user } from '@/test-utils'
import desktop from './manifest'
import { installApp, removeApp } from './test-app'

beforeEach(() => {
  server.use(http.get(`${API}/me/settings-schemas`, () => HttpResponse.json({ items: [] })))
})
afterEach(removeApp)

const auth = (change: Partial<typeof user> = {}) => ({
  user: { ...user, ...change },
  isLoading: false,
  signOut: async () => undefined,
})

function show() {
  renderWithRouter(
    <AuthContext value={auth()}>
      <ModuleRegistry value={[desktop]}>
        <SettingsSections level="account" />
      </ModuleRegistry>
    </AuthContext>,
  )
}

test('the settings follow the app, which does what is asked', async () => {
  const { bridge, become } = installApp()
  show()
  const atLogin = await screen.findByRole('switch', {
    name: 'Open when you log in to this computer',
  })
  expect(atLogin).not.toBeChecked()
  await userEvent.click(atLogin)
  expect(bridge.change).toHaveBeenCalledWith({ openAtLogin: true })
  await waitFor(() => expect(atLogin).toBeChecked())

  await userEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
  expect(bridge.checkForUpdate).toHaveBeenCalled()
  act(() => become({ update: { status: 'ready', version: '2.21.0' } }))
  const updates = screen.getByRole('region', { name: 'Updates' })
  expect(within(updates).getByText(/2\.21\.0 is available/)).toBeVisible()
  await userEvent.click(within(updates).getByRole('button', { name: 'Restart' }))
  await waitFor(() => expect(bridge.restart).toHaveBeenCalled())
})

test('the icon in the tray or menu bar can be hidden, in an app that has the choice', async () => {
  const { bridge, become } = installApp()
  show()
  const icon = await screen.findByRole('switch', { name: 'Show in the system tray' })
  expect(icon).toBeChecked()
  await userEvent.click(icon)
  expect(bridge.change).toHaveBeenCalledWith({ trayIcon: false })
  await waitFor(() => expect(icon).not.toBeChecked())
  act(() => become({ settings: { openAtLogin: false, keepRunning: true } }))
  expect(icon).not.toBeInTheDocument()
})

test('an update that did not start is explained', async () => {
  installApp({ rolledBack: '2.21.0' })
  show()
  expect(await screen.findByText(/2\.21\.0 couldn’t start here/)).toBeVisible()
})

test('a backup that failed is said where the backups are set', async () => {
  const { become } = installApp()
  show()
  await screen.findByText('Backup folder')
  expect(screen.queryByText(/last backup didn’t work/)).not.toBeInTheDocument()
  const backups = { folder: '/Volumes/USB', isDefault: false, last: null, failed: true }
  act(() => become({ backups }))
  expect(screen.getByText(/last backup didn’t work/)).toBeVisible()
})

test('in a browser there is nothing of the desktop app', () => {
  show()
  expect(screen.queryByRole('switch')).not.toBeInTheDocument()
  expect(screen.queryByText('Updates')).not.toBeInTheDocument()
})

test('the server for AI clients and scripts is turned on and set up', async () => {
  const { bridge, become } = installApp()
  show()
  const on = await screen.findByRole('switch', { name: 'Enable API and MCP server' })
  expect(on).not.toBeChecked()
  expect(screen.queryByLabelText('Port')).not.toBeInTheDocument()
  await userEvent.click(on)
  expect(bridge.setConnections).toHaveBeenLastCalledWith({ on: true })

  const port = await screen.findByLabelText('Port')
  expect(port).toHaveValue('16180')
  // Nothing opens on the way to a number, or for one that is none.
  await userEvent.clear(port)
  await userEvent.type(port, '80')
  expect(port).toBeInvalid()
  await userEvent.tab()
  expect(port).toHaveValue('16180')
  expect(bridge.setConnections).toHaveBeenCalledTimes(1)
  await userEvent.clear(port)
  await userEvent.type(port, '16200{Enter}')
  expect(bridge.setConnections).toHaveBeenLastCalledWith({ port: 16200 })

  expect(screen.queryByText(/already in use/)).not.toBeInTheDocument()
  act(() => become({ connections: { on: true, access: 'computer', port: 16200, portInUse: true } }))
  expect(screen.getByText('Port 16200 is already in use. Choose another port.')).toBeVisible()
  // The other program may have let go of it.
  await userEvent.type(screen.getByLabelText('Port'), '{Enter}')
  expect(bridge.setConnections).toHaveBeenCalledTimes(3)
  expect(bridge.setConnections).toHaveBeenLastCalledWith({ port: 16200 })
  expect(screen.queryByText(/the server stops/)).not.toBeInTheDocument()
  act(() => become({ settings: { openAtLogin: false, keepRunning: false } }))
  expect(screen.getByText(/the server stops when you close the window/)).toBeVisible()
})

test('an account without sign-in, out of reach, has no settings for either', async () => {
  const groups = (change: Partial<typeof user>) =>
    renderHook(() => useAllSettingsSections().map((section) => section.id), {
      wrapper: ({ children }) => <AuthContext value={auth(change)}>{children}</AuthContext>,
    }).result.current
  const others = ['sign-in', 'passkeys', 'sessions', 'assistant-mcp', 'assistant-mcp-permissions']
  expect(groups({})).toEqual(expect.arrayContaining(others))
  const own = groups({ signs_in: false, reachable: false, connectable: false })
  expect(own.filter((id) => others.includes(id))).toEqual([])
  // A token from before can still be revoked.
  expect(own).toEqual(expect.arrayContaining(['profile', 'assistant-connections']))
})

test('notifications are shown by the app, once turned on', async () => {
  const { bridge } = installApp()
  let on = false
  server.use(
    http.get(`${API}/me/notifications/config`, () =>
      HttpResponse.json({ public_key: 'k', app_on: on }),
    ),
    http.put(`${API}/me/notifications/app`, async ({ request }) => {
      on = ((await request.json()) as { on: boolean }).on
      return HttpResponse.json({ on })
    }),
  )
  const { result } = renderHook(() => useDeviceState())
  await act(() => syncDevice())
  expect(result.current).toBe('off')
  await act(() => enableDevice())
  expect(result.current).toBe('on')
  // The first one makes the system ask for permission.
  expect(bridge.notify).toHaveBeenCalledTimes(1)

  const event = { title: 'Quiz', body: 'In 1 hour', url: '/p/1', tag: 't', hidden_only: true }
  notifications.realtimeUpdates['notifications.message'](event)
  expect(bridge.notify).toHaveBeenLastCalledWith({
    title: 'Quiz',
    body: 'In 1 hour',
    url: '/p/1',
    tag: 't',
    hiddenOnly: true,
  })

  // A window of its own hears it too: once is enough.
  window.history.replaceState(null, '', '/window/settings')
  onTestFinished(() => window.history.replaceState(null, '', '/'))
  notifications.realtimeUpdates['notifications.message'](event)
  expect(bridge.notify).toHaveBeenCalledTimes(2)
})
