import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { API, renderWithRouter, server } from '@/test-utils'
import { AssistantDock } from './components/AssistantDock'
import { panel } from './store'

// The panel's code fails to load while offline.
const code = vi.hoisted(() => ({ offline: true }))
vi.mock('./components/AssistantPanel', async () => {
  if (code.offline) throw new Error('Failed to fetch dynamically imported module')
  return { AssistantPanel: () => <p>Conversation</p> }
})

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => {
  server.resetHandlers()
  vi.restoreAllMocks()
})
afterAll(() => server.close())

test('a Sem panel whose code fails to load says so in the panel, keeps the page, and retries', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  server.use(http.post(`${API}/me/ui-state\\:get`, () => HttpResponse.json({ items: {} })))
  renderWithRouter(
    <AssistantDock>
      <h1>Today</h1>
    </AssistantDock>,
  )

  act(() => panel.open())
  expect(await screen.findByText('Something went wrong here')).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Today' })).toBeInTheDocument()

  code.offline = false
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByText('Conversation')).toBeInTheDocument()
})
