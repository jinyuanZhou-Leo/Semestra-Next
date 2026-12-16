import { act, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { API, renderWithRouter, server } from '@/test-utils'
import { PHONE_QUERY } from '@/app/device'
import { setLocale } from '@/paraglide/runtime'
import { ModuleRegistry } from '../registry'
import { CommandCenter } from './CommandCenter'

// Pass-through mocks: the modules are the real ones, nothing is replaced. They only count when
// the palette's code and the pinyin dictionary are first imported (one count per file: the module
// cache runs a factory once), which jsdom has no network to observe. Not a pattern for mocking
// our own modules' behaviour.
const imported = vi.hoisted(() => ({ palette: 0, pinyin: 0 }))
vi.mock('./CommandPalette', async (importOriginal) => {
  imported.palette += 1
  return importOriginal()
})
vi.mock('pinyin-pro', async (importOriginal) => {
  imported.pinyin += 1
  return importOriginal()
})

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => {
  server.resetHandlers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setLocale('en', { reload: false })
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
  // An English interface: the dictionary waits for a palette with Chinese entries.
  expect(imported.pinyin).toBe(0)
})

test('with a Chinese interface the pinyin dictionary preloads with the palette', async () => {
  server.use(
    http.get(`${API}/layouts/nav/:kind`, () =>
      HttpResponse.json({ scope_type: 'program', order: [], hidden: [] }),
    ),
  )
  setLocale('zh-CN', { reload: false })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  phone(false)
  renderWithRouter(
    <ModuleRegistry value={[]}>
      <CommandCenter />
    </ModuleRegistry>,
  )
  await act(() => vi.advanceTimersByTimeAsync(2000))
  vi.useRealTimers()
  await waitFor(() => expect(imported.pinyin).toBe(1))
})
