import { act, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { saveUiPref } from '@/app/ui-pref'
import { API, renderWithRouter, server } from '@/test-utils'
import { academicsHandlers, defaultWorld, type World } from '../test-data'
import { HolidayMoment, useHolidayMoment } from './HolidayMoment'

const TODAY = '2026-12-26:christmas'
const SEEN = 'academics.holiday_seen.p1'

const code = vi.hoisted(() => ({ missing: false }))
// The scenes' file as the network gives it: there, or not.
vi.mock('./moment-layer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./moment-layer')>()
  return {
    get default() {
      if (code.missing) throw new Error('Failed to fetch dynamically imported module')
      return actual.default
    },
  }
})

let world: World
let recorded: unknown[]
let visibility: DocumentVisibilityState

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-26T17:00:00Z'))
  world = defaultWorld()
  world.holidayTouches = true
  world.uiState = { 'onboarding.tour_done': true, 'release.last_seen': SEMESTRA_VERSION }
  recorded = []
  code.missing = false
  visibility = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  server.use(
    http.put(`${API}/me/ui-state/${SEEN}`, async ({ request }) => {
      const { value } = (await request.json()) as { value: unknown }
      recorded.push(value)
      return HttpResponse.json({ key: SEEN, value })
    }),
    ...academicsHandlers(world),
  )
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function Shell() {
  const { playing, snow } = useHolidayMoment('p1')
  return (
    <main data-snow={snow}>
      The page
      <HolidayMoment playing={playing} />
    </main>
  )
}

const page = () => screen.findByText('The page')
const scene = () => document.querySelector('[data-holiday-scene]')
/** Longer than the delay before an animation starts. */
const past = () => act(() => new Promise((resolve) => setTimeout(resolve, 1200)))

test('plays once a day, with the snow falling, and records it', async () => {
  const first = renderWithRouter(<Shell />)
  await waitFor(() => expect(scene()).toBeInTheDocument())
  expect(await page()).toHaveAttribute('data-snow', 'falling')
  await waitFor(() => expect(recorded).toEqual([TODAY]))
  first.unmount()

  world.uiState[SEEN] = TODAY
  renderWithRouter(<Shell />)
  await waitFor(async () => expect(await page()).toHaveAttribute('data-snow', 'lying'))
  await past()
  expect(scene()).toBeNull()
})

test('a hidden window plays nothing until it is looked at', async () => {
  visibility = 'hidden'
  renderWithRouter(<Shell />)
  await page()
  await past()
  expect(scene()).toBeNull()
  expect(recorded).toEqual([])

  visibility = 'visible'
  act(() => void document.dispatchEvent(new Event('visibilitychange')))
  await waitFor(() => expect(scene()).toBeInTheDocument())
})

test('another window that played it meanwhile has played it for this one', async () => {
  visibility = 'hidden'
  renderWithRouter(<Shell />)
  await page()
  await past()
  world.uiState[SEEN] = TODAY
  visibility = 'visible'
  act(() => void document.dispatchEvent(new Event('visibilitychange')))
  await waitFor(async () => expect(await page()).toHaveAttribute('data-snow', 'lying'))
  expect(scene()).toBeNull()
  expect(recorded).toEqual([])
})

test('waits for "What\'s new" to be closed', async () => {
  world.uiState['release.last_seen'] = '0.0.0-a'
  const { queryClient } = renderWithRouter(<Shell />)
  await page()
  await past()
  expect(scene()).toBeNull()
  expect(recorded).toEqual([])

  await act(() => saveUiPref(queryClient, 'release.last_seen', SEMESTRA_VERSION))
  await waitFor(() => expect(scene()).toBeInTheDocument())
})

test('code that cannot be loaded leaves the page as it is, and the day unrecorded', async () => {
  code.missing = true
  renderWithRouter(<Shell />)
  await waitFor(async () => expect(await page()).toHaveAttribute('data-snow', 'lying'))
  expect(scene()).toBeNull()
  expect(recorded).toEqual([])
})

test('with reduced motion nothing plays and the snow is there at once', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('reduced-motion'),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }))
  renderWithRouter(<Shell />)
  await waitFor(async () => expect(await page()).toHaveAttribute('data-snow', 'lying'))
  await past()
  expect(scene()).toBeNull()
  expect(recorded).toEqual([])
})
