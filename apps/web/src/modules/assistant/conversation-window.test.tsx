import type { AgentSessionDetail } from '@semestra/api-client'
import { act, cleanup, screen, waitFor } from '@testing-library/react'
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
  // Unmounting cancels idle callbacks, which the stubs below must still answer.
  cleanup()
  server.resetHandlers()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(navigator, 'connection')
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

function holdIdleCallbacks() {
  const queue: IdleRequestCallback[] = []
  vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) => queue.push(callback))
  vi.stubGlobal('cancelIdleCallback', () => {})
  return {
    pending: () => queue.length,
    /** Runs the idle callbacks that are waiting, and those they start, until none are left. */
    async flush() {
      while (queue.length > 0)
        await act(async () => queue.splice(0).forEach((run) => run({} as IdleDeadline)))
    },
  }
}

function serveConversation(): { fetched: () => boolean } {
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
  return { fetched: () => fetched }
}

test('earlier messages wait until the messages are shown, not while the renderer loads', async () => {
  // While only the short loading state shows, the viewport is at its top: anything watched there
  // is near it. Once the messages show, the scroller is at the end, far from the first of them.
  const idle = holdIdleCallbacks()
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
  const served = serveConversation()
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  await waitFor(() => expect(served.fetched()).toBe(true))
  await whenIdle()
  atTop = false
  renderer.arrive()
  expect(await screen.findByText('Answer 24')).toBeInTheDocument()
  await whenIdle()
  expect(document.querySelectorAll('[data-slot=message-scroller-item]')).toHaveLength(20)
  expect(screen.queryByText('Question 14')).not.toBeInTheDocument()
  expect(idle.pending()).toBeGreaterThan(0)
})

test('earlier messages are filled in while the browser is idle, without scrolling', async () => {
  const idle = holdIdleCallbacks()
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return []
      }
    },
  )
  const served = serveConversation()
  renderer.arrive()
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  await waitFor(() => expect(served.fetched()).toBe(true))
  expect(await screen.findByText('Answer 24')).toBeInTheDocument()
  // Opens with the latest 20 items only.
  expect(screen.queryByText('Question 0')).not.toBeInTheDocument()
  await idle.flush()
  // Find in page can reach the first message although nothing was scrolled.
  expect(screen.getByText('Question 0')).toBeInTheDocument()
  expect(document.querySelectorAll('[data-slot=message-scroller-item]')).toHaveLength(50)
})

function noObserver() {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return []
      }
    },
  )
}

test('the log does not announce earlier messages as they are filled in, and announces after', async () => {
  const idle = holdIdleCallbacks()
  noObserver()
  const served = serveConversation()
  renderer.arrive()
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  await waitFor(() => expect(served.fetched()).toBe(true))
  await screen.findByText('Answer 24')
  const log = () => document.querySelector('[data-slot=message-scroller-content]')
  expect(log()).toHaveAttribute('role', 'log')
  expect(log()).toHaveAttribute('aria-live', 'off')
  await idle.flush()
  expect(log()).not.toHaveAttribute('aria-live')
})

test('earlier messages are filled in with Save-Data on', async () => {
  const idle = holdIdleCallbacks()
  Object.defineProperty(navigator, 'connection', { value: { saveData: true }, configurable: true })
  noObserver()
  const served = serveConversation()
  renderer.arrive()
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  await waitFor(() => expect(served.fetched()).toBe(true))
  await screen.findByText('Answer 24')
  await idle.flush()
  expect(screen.getByText('Question 0')).toBeInTheDocument()
})

test('earlier messages are filled in without requestIdleCallback, a batch at a time', async () => {
  vi.stubGlobal('requestIdleCallback', undefined)
  noObserver()
  const served = serveConversation()
  renderer.arrive()
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  await waitFor(() => expect(served.fetched()).toBe(true))
  await screen.findByText('Answer 24')
  // Not all at once: the first batch shows 20 earlier items before the rest.
  expect(screen.queryByText('Question 0')).not.toBeInTheDocument()
  await waitFor(() => expect(screen.getByText('Question 0')).toBeInTheDocument())
})
