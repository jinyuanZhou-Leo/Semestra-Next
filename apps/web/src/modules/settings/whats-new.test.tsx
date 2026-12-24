import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { PHONE_QUERY } from '@/app/device'
import { API, newQueryClient, renderWithRouter, server } from '@/test-utils'
import { type Release, versionsBetween } from './release-notes'
import { pendingAnnouncement, WhatsNew } from './WhatsNew'

const ONBOARDING = { path: '/onboarding', at: '/onboarding' }

const confetti = vi.hoisted(() => vi.fn<(options: object) => Promise<null>>())
vi.mock('canvas-confetti', () => ({ default: confetti }))

const RELEASES: Release[] = [
  {
    version: '1.2.0',
    date: '2026-12-01',
    level: 'minor',
    items: [
      { kind: 'fixed', en: 'Fixed the week view.', zh: '修好了周视图。' },
      { kind: 'new', en: 'Drag categories to reorder them.', zh: '可以拖动调整分类顺序。' },
    ],
  },
  {
    version: '1.1.1',
    date: '2026-11-20',
    level: 'patch',
    items: [{ kind: 'fixed', en: 'Fixed a typo.', zh: '修了一个错别字。' }],
  },
  {
    version: '1.1.0',
    date: '2026-11-03',
    level: 'minor',
    items: [{ kind: 'improved', en: 'Smoother scrolling.', zh: '滚动更顺滑。' }],
  },
  {
    version: '1.0.0',
    date: '2026-10-22',
    level: 'major',
    items: [{ kind: 'new', en: 'Semestra 1.0.', zh: 'Semestra 1.0。' }],
  },
]

vi.mock('./release-notes', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./release-notes')>()
  return {
    ...actual,
    releaseVersions: () => RELEASES.map((r) => r.version),
    loadRelease: async (version: string) => RELEASES.find((r) => r.version === version),
    releasesBetween: async (after: string, upTo: string) =>
      actual
        .versionsBetween(
          RELEASES.map((r) => r.version),
          after,
          upTo,
        )
        .flatMap((version) => RELEASES.filter((r) => r.version === version)),
  }
})

beforeAll(async () => {
  // The dialog's code (with the settings framework) takes a few seconds to load the first time.
  await import('./WhatsNewDialog')
}, 30_000)
beforeEach(() => {
  confetti.mockClear()
})

function backend(stored: Record<string, unknown>) {
  const writes: [string, unknown][] = []
  server.use(
    http.post(`${API}/me/ui-state\\:get`, async ({ request }) => {
      const body = (await request.json()) as { keys?: string[]; prefixes?: string[] }
      const items = Object.fromEntries(
        Object.entries(stored).filter(
          ([key]) =>
            body.keys?.includes(key) || body.prefixes?.some((prefix) => key.startsWith(prefix)),
        ),
      )
      return HttpResponse.json({ items })
    }),
    http.put(`${API}/me/ui-state/:key`, async ({ params, request }) => {
      const { value } = (await request.json()) as { value: unknown }
      stored[String(params.key)] = value
      writes.push([String(params.key), value])
      return HttpResponse.json({ key: params.key, value })
    }),
  )
  return { stored, writes }
}

test('announces the minor and major releases since the last one seen, skipping patches', async () => {
  backend({ 'release.last_seen': '1.0.0', 'onboarding.tour_done': true })
  const { releases, more } = await pendingAnnouncement(newQueryClient(), '1.2.0')
  expect(releases.map((r) => r.version)).toEqual(['1.2.0', '1.1.0'])
  expect(more).toBe(0)
})

test('only patches since the last one seen: nothing to show, and the version is remembered', async () => {
  const state = backend({ 'release.last_seen': '1.1.0', 'onboarding.tour_done': true })
  const queryClient = newQueryClient()
  const { releases } = await pendingAnnouncement(queryClient, '1.1.1')
  expect(releases).toEqual([])
  await waitFor(() => expect(state.stored['release.last_seen']).toBe('1.1.1'))
})

test('an account going through onboarding has everything in this version, whenever it finishes', async () => {
  const state = backend({})
  renderWithRouter(<WhatsNew version="1.2.0" />, undefined, ONBOARDING)
  await waitFor(() => expect(state.stored['release.last_seen']).toBe('1.2.0'))
  // Even where the tour's own record never got written (the tab was closed before the end).
  const { releases } = await pendingAnnouncement(newQueryClient(), '1.2.0')
  expect(releases).toEqual([])
})

test('onboarding for another first Program does not skip what was not announced yet', async () => {
  const state = backend({ 'release.last_seen': '1.1.0' })
  renderWithRouter(<WhatsNew version="1.2.0" />, undefined, ONBOARDING)
  await new Promise((resolve) => setTimeout(resolve, 500))
  expect(state.writes).toEqual([])
})

test('an account from before release notes hears about everything, newest first', async () => {
  backend({ 'onboarding.tour_done': true })
  const { releases, more } = await pendingAnnouncement(newQueryClient(), '1.2.0')
  expect(releases.map((r) => r.version)).toEqual(['1.2.0', '1.1.0', '1.0.0'])
  expect(more).toBe(0)
})

test('pre-releases sort before their final release, which replaces them in the dialog', () => {
  const versions = ['1.9.0', '2.0.0-beta.0', '2.0.0-beta.1', '2.0.0', '2.0.1']
  expect(versionsBetween(versions, '2.0.0-beta.0', '2.0.0-beta.1')).toEqual(['2.0.0-beta.1'])
  expect(versionsBetween(versions, '1.9.0', '2.0.0')).toEqual(['2.0.0'])
  expect(versionsBetween(versions, '2.0.0-beta.1', '2.0.1')).toEqual(['2.0.1', '2.0.0'])
})

test('an older tab never moves the seen version back', async () => {
  const state = backend({ 'release.last_seen': '1.2.0', 'onboarding.tour_done': true })
  const { releases } = await pendingAnnouncement(newQueryClient(), '1.1.0')
  expect(releases).toEqual([])
  expect(state.writes).toEqual([])
})

test('shows the dialog with confetti, and closing it remembers the version', async () => {
  const state = backend({ 'release.last_seen': '1.1.0', 'onboarding.tour_done': true })
  renderWithRouter(<WhatsNew version="1.2.0" />)
  const dialog = await screen.findByRole('dialog')
  expect(dialog).toHaveTextContent("What's new in Semestra 1.2")
  // Grouped "New" before "Fixed", whatever the order in the file.
  const headings = [...dialog.querySelectorAll('section[aria-label]')].map((section) =>
    section.getAttribute('aria-label'),
  )
  expect(headings).toEqual(['New', 'Fixed'])
  await waitFor(() => expect(confetti).toHaveBeenCalledTimes(2))

  await userEvent.click(screen.getByRole('button', { name: 'Got it' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await waitFor(() => expect(state.stored['release.last_seen']).toBe('1.2.0'))
})

test('waits while the tour is still due', async () => {
  backend({ 'release.last_seen': '1.1.0', 'onboarding.tour_done': false })
  renderWithRouter(<WhatsNew version="1.2.0" />)
  await new Promise((resolve) => setTimeout(resolve, 900))
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('on a phone, which never shows the tour, it does not wait for it', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === PHONE_QUERY,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
  backend({ 'release.last_seen': '1.1.0', 'onboarding.tour_done': false })
  renderWithRouter(<WhatsNew version="1.2.0" />)
  expect(await screen.findByRole('dialog')).toHaveTextContent("What's new in Semestra 1.2")
  vi.unstubAllGlobals()
})

test('counts the versions left out of the dialog', async () => {
  const { default: WhatsNewDialog } = await import('./WhatsNewDialog')
  const minors = RELEASES.filter((r) => r.level !== 'patch')
  renderWithRouter(
    <WhatsNewDialog announcement={{ releases: minors, more: 2 }} onClose={() => {}} />,
  )
  const dialog = await screen.findByRole('dialog')
  expect(dialog).toHaveTextContent('5 updates since you last opened Semestra')
  expect(dialog).toHaveTextContent('Older updates are listed in Settings → About.')
})
