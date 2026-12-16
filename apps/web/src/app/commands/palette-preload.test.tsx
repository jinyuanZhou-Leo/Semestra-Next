import { act, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { API, renderWithRouter, server } from '@/test-utils'
import { PHONE_QUERY } from '../mobile/phone'
import { ModuleRegistry } from '../registry'
import { CommandCenter } from './CommandCenter'

// Watches when the palette's code is first imported; the module itself is the real one.
const imported = vi.hoisted(() => ({ palette: 0 }))
vi.mock('./CommandPalette', async (importOriginal) => {
  imported.palette += 1
  return importOriginal()
})

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => {
  server.resetHandlers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
afterAll(() => server.close())

function phone(matches: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: matches && query === PHONE_QUERY,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }))
}

test('the palette preloads once the page settles, except on a phone (only ⌘K opens it there)', async () => {
  server.use(
    http.get(`${API}/layouts/nav/:kind`, () =>
      HttpResponse.json({ scope_type: 'program', order: [], hidden: [] }),
    ),
  )
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  phone(true)
  const onPhone = renderWithRouter(
    <ModuleRegistry value={[]}>
      <CommandCenter />
    </ModuleRegistry>,
  )
  await act(() => vi.advanceTimersByTimeAsync(10_000))
  expect(imported.palette).toBe(0)
  onPhone.unmount()

  phone(false)
  renderWithRouter(
    <ModuleRegistry value={[]}>
      <CommandCenter />
    </ModuleRegistry>,
  )
  await act(() => vi.advanceTimersByTimeAsync(2000))
  vi.useRealTimers()
  await waitFor(() => expect(imported.palette).toBe(1))
})
