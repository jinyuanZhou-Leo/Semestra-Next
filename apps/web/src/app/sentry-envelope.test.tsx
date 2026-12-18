import * as Sentry from '@sentry/react'
import { createRootRoute, createRoute, createRouter } from '@tanstack/react-router'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { API, server } from '@/test-utils'

// The real SDK with its real settings (`startSentry`), but a transport that keeps what would be
// sent, so this checks what leaves the browser, not what we think we handed the SDK. A new SDK
// version that changes where a URL ends up fails here.
const sent = vi.hoisted(() => ({ envelopes: [] as unknown[] }))
vi.mock('@sentry/react', async (importOriginal) => {
  const real = await importOriginal<typeof import('@sentry/react')>()
  return {
    ...real,
    init: (options: Parameters<typeof real.init>[0]) =>
      real.init({
        ...options,
        transport: () => ({
          send: async (envelope) => {
            sent.envelopes.push(envelope)
            return {}
          },
          flush: async () => true,
        }),
      }),
  }
})

const ID = '0198f3c2-7b1e-7a55-9c0d-3e1f6a2b4c5d'
const SECRETS = [ID, 'mat137', 'Ann', 'thesis', 'frag-secret', 'lecture-notes.pdf', 'q=Ann']

afterEach(() => {
  vi.unstubAllEnvs()
  window.history.replaceState(null, '', '/')
  sent.envelopes.length = 0
})

describe('what the browser SDK sends', () => {
  it('has no id, query string, fragment or file name from the page address, an error or a request', async () => {
    vi.stubEnv('VITE_SENTRY_TRACES_SAMPLE_RATE', '1')
    vi.stubEnv('VITE_API_ORIGIN', '')
    server.use(http.get(`${API}/courses/:id/files`, () => HttpResponse.json({})))
    // The page is none of the router's routes: its SDK then names the page by its address.
    window.history.replaceState(
      null,
      '',
      `/p/${ID}/c/mat137/lecture-notes.pdf?name=Ann#frag-secret`,
    )
    const root = createRootRoute()
    const router = createRouter({
      routeTree: root.addChildren([createRoute({ getParentRoute: () => root, path: '/known' })]),
    })

    const { startSentry } = await import('./sentry-client')
    const report = startSentry('https://key@example.invalid/1', router)
    const url = `${API}/courses/${ID}/files?q=Ann&thesis=1#frag-secret`
    await Sentry.startSpan({ name: 'work', op: 'ui.action' }, async () => {
      await (await fetch(url)).text() // a breadcrumb
      // What the SDK's fetch instrumentation makes of a request (its own span never ends here:
      // jsdom's `Response` stream does not finish), with the attributes it puts on it.
      Sentry.startSpan(
        {
          name: `GET ${url}`,
          op: 'http.client',
          attributes: {
            'url.full': url,
            'http.url': url,
            'http.query': '?q=Ann&thesis=1',
            'http.fragment': '#frag-secret',
            'http.request.method': 'GET',
          },
        },
        () => {},
      )
    })
    report(new Error('boom'), { mechanism: 'onerror' })
    Sentry.getActiveSpan()?.end() // the page's span, which carries the others out
    await Sentry.flush(1000)

    const text = JSON.stringify(sent.envelopes)
    // Something of each kind was sent, or the check below would pass on nothing.
    expect(text).toContain('boom')
    expect(text).toContain('"fetch"')
    expect(text).toContain('http.client')
    for (const secret of SECRETS) expect(text).not.toContain(secret)
    // The query string and fragment are gone with their `?` and `#`.
    expect(text).not.toMatch(/\.pdf|\?name|\?q|#frag|name=Ann/)
  })
})
