import type { AgentSessionDetail } from '@semestra/api-client'
import { act, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { academicsHandlers, defaultWorld } from '@/modules/academics/test-data'
import { API, renderWithRouter, server } from '@/test-utils'
import { whenIdle } from '@/test-render-count'
import { Conversation } from './components/Conversation'

// The answer renderer is a chunk of its own (`Markdown`). Here it arrives when the test says, as
// it would over a slow network: one of the libraries it is made of waits for `renderer.arrive()`.
const renderer = vi.hoisted(() => {
  let arrive!: () => void
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve
  })
  return { arrived, arrive }
})
vi.mock('@streamdown/cjk', async (importOriginal) => {
  await renderer.arrived
  return importOriginal()
})

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => {
  server.resetHandlers()
  vi.unstubAllGlobals()
})
afterAll(() => server.close())

const NOW = '2026-10-19T12:00:00Z'

function detail(turns: number): AgentSessionDetail {
  const message = (id: string, role: 'user' | 'assistant', text: string) => ({
    id,
    role,
    content: [{ type: 'text', text }],
    model: null,
    input_tokens: null,
    output_tokens: null,
    created_at: NOW,
  })
  return {
    session: {
      id: 's1',
      title: 'Long',
      program_id: 'p1',
      scope: { program_id: 'p1', term_id: null },
      model: null,
      pinned: false,
      temporary: false,
      created_at: NOW,
      updated_at: NOW,
      archived_at: null,
    },
    messages: Array.from({ length: turns }, (_, i) => [
      message(`u${i}`, 'user', `Question ${i}`),
      message(`a${i}`, 'assistant', `Answer ${i}`),
    ]).flat(),
    calls: [],
    attachments: [],
    generating: false,
  }
}

test('earlier messages wait until the messages are shown, not while the renderer loads', async () => {
  // While only the short loading state shows, the viewport is at its top: anything watched there
  // is near it. Once the messages show, the scroller is at the end, far from the first of them.
  let atTop = true
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        if (!atTop) return
        setTimeout(() =>
          act(() =>
            this.callback(
              [{ isIntersecting: true, target } as IntersectionObserverEntry],
              this as unknown as IntersectionObserver,
            ),
          ),
        )
      }
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return []
      }
    },
  )
  let fetched = false
  server.use(
    http.get(`${API}/ai/status`, () =>
      HttpResponse.json({
        items: [
          {
            purpose: 'chat',
            available: true,
            source: 'default',
            provider_id: 'pv1',
            provider_kind: 'anthropic',
            provider_name: 'Anthropic',
            model: 'm',
          },
        ],
      }),
    ),
    http.get(`${API}/agent/sessions/s1`, () => {
      fetched = true
      return HttpResponse.json(detail(25))
    }),
    http.get(`${API}/agent/sessions/s1/events`, () => new HttpResponse(null, { status: 204 })),
    http.get(`${API}/agent/skills`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/agent/sessions`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/me/settings/assistant`, () =>
      HttpResponse.json({ namespace: 'assistant', values: {}, inherited: {} }),
    ),
    http.get(`${API}/programs/p1/file-names`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/ai/providers`, () => HttpResponse.json({ items: [] })),
    ...academicsHandlers(defaultWorld()),
  )
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  await waitFor(() => expect(fetched).toBe(true))
  await whenIdle()
  atTop = false
  renderer.arrive()
  expect(await screen.findByText('Answer 24')).toBeInTheDocument()
  await whenIdle()
  expect(document.querySelectorAll('[data-slot=message-scroller-item]')).toHaveLength(20)
  expect(screen.queryByText('Question 14')).not.toBeInTheDocument()
})
