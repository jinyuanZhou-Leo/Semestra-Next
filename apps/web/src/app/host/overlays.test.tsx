import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { WhatsNew } from '@/modules/settings/WhatsNew'
import { API, renderWithRouter, server } from '@/test-utils'
import { Overlays } from './Overlays'

// The dialog's code cannot be loaded (offline, a flaky network).
vi.mock('@/modules/settings/WhatsNewDialog', () => {
  throw new Error('Failed to fetch dynamically imported module')
})

vi.mock('@/modules/settings/release-notes', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/modules/settings/release-notes')>()
  const release = {
    version: '1.2.0',
    date: '2026-12-01',
    level: 'minor' as const,
    items: [{ kind: 'new' as const, en: 'Drag categories.', zh: '可以拖动分类。' }],
  }
  return {
    ...actual,
    releaseVersions: () => ['1.1.0', '1.2.0'],
    loadRelease: async (version: string) => (version === '1.2.0' ? release : undefined),
    releasesBetween: async () => [release],
  }
})

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => {
  server.resetHandlers()
  vi.restoreAllMocks()
})
afterAll(() => server.close())

test("an overlay that fails (What's new, its code not loading) leaves the app, and the version unseen", async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  const stored: Record<string, unknown> = {
    'release.last_seen': '1.1.0',
    'onboarding.tour_done': true,
  }
  const writes: string[] = []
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
    http.put(`${API}/me/ui-state/:key`, ({ params }) => {
      writes.push(String(params.key))
      return HttpResponse.json({ key: params.key, value: null })
    }),
  )
  function Announcement() {
    return <WhatsNew version="1.2.0" />
  }

  renderWithRouter(
    <>
      <main>
        <h1>Today</h1>
      </main>
      <Overlays components={[Announcement]} />
    </>,
  )

  // The failure was reported (and the app kept).
  await waitFor(() => expect(errors).toHaveBeenCalled())
  expect(screen.getByRole('heading', { name: 'Today' })).toBeInTheDocument()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  // Not marked as seen: the next visit announces it again.
  expect(writes).toEqual([])
})
