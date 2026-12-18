import { notFound } from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const sdk = vi.hoisted(() => ({
  init: vi.fn<(options: any) => void>(),
  captureException: vi.fn<(...args: unknown[]) => void>(),
  captureReactException: vi.fn<(...args: unknown[]) => void>(),
  breadcrumbsIntegration: vi.fn<(options: unknown) => { name: string }>(() => ({
    name: 'Breadcrumbs',
  })),
  tanstackRouterBrowserTracingIntegration: vi.fn<(router: unknown) => { name: string }>(() => ({
    name: 'BrowserTracing',
  })),
}))
vi.mock('@sentry/react', () => sdk)

const router = {} as never

/** `app/sentry.ts` as a build with (or without) a DSN sees it. */
async function load(dsn: string | undefined, traces?: string) {
  vi.resetModules()
  vi.stubEnv('VITE_SENTRY_DSN', dsn ?? '')
  vi.stubEnv('VITE_SENTRY_TRACES_SAMPLE_RATE', traces ?? '')
  vi.stubEnv('VITE_API_ORIGIN', 'https://api.example.com')
  return import('./sentry')
}

const options = () => sdk.init.mock.calls[0]![0]
const started = () => vi.waitFor(() => expect(sdk.init).toHaveBeenCalledOnce())

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

describe('without a DSN', () => {
  it('starts nothing and leaves React’s error output alone', async () => {
    const { initSentry, onCaughtError } = await load(undefined)
    initSentry(router)
    expect(onCaughtError).toBeUndefined()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(sdk.init).not.toHaveBeenCalled()
  })
})

describe('with a DSN', () => {
  it('reports what was raised before the SDK loaded, once it has started, and never twice', async () => {
    const { initSentry, onCaughtError } = await load('https://key@example.invalid/1')
    initSentry(router)
    const removed = vi.spyOn(window, 'removeEventListener')
    const early = new Error('boundary')
    onCaughtError!(early, { componentStack: '\n  at Page' })
    window.dispatchEvent(new ErrorEvent('error', { error: new Error('global') }))
    expect(sdk.init).not.toHaveBeenCalled()
    await started()

    expect(sdk.captureReactException).toHaveBeenCalledWith(
      early,
      { componentStack: '\n  at Page' },
      expect.anything(),
    )
    expect(sdk.captureException).toHaveBeenCalledOnce()
    // The SDK's own handlers take over: ours are gone, and later boundary errors go straight through.
    expect(removed).toHaveBeenCalledWith('error', expect.any(Function))
    expect(removed).toHaveBeenCalledWith('unhandledrejection', expect.any(Function))
    onCaughtError!(new Error('later boundary'), { componentStack: '' })
    expect(sdk.captureReactException).toHaveBeenCalledTimes(2)
    expect(console.error).toHaveBeenCalledWith(early, '\n  at Page')
  })

  it('keeps only a few errors while the SDK downloads', async () => {
    const { initSentry, onCaughtError } = await load('https://key@example.invalid/1')
    initSentry(router)
    for (let i = 0; i < 50; i++) onCaughtError!(new Error(String(i)), { componentStack: 'x' })
    await started()
    expect(sdk.captureReactException.mock.calls.length).toBeLessThan(50)
  })

  it('reports no expected failures: answers below 500, cancelled requests, not-found', async () => {
    const { initSentry } = await load('https://key@example.invalid/1')
    initSentry(router)
    await started()
    const { beforeSend } = options()
    // The module registry was reset: the same `ApiError` the client's filter knows.
    const { ApiError } = await import('./api')
    const send = (originalException: unknown) =>
      beforeSend({ request: { url: '/p/x?y=1' } }, { originalException })
    expect(send(new ApiError('common.not_found', {}, 404))).toBeNull()
    expect(send(new ApiError('network', {}, 0))).toBeNull()
    expect(send(new DOMException('Aborted', 'AbortError'))).toBeNull()
    expect(send(new TypeError('Failed to fetch'))).toBeNull()
    expect(send(notFound())).toBeNull()
    expect(send(new ApiError('unknown', {}, 500))).toMatchObject({ request: { url: '/p/x' } })
    expect(send(new Error('bug'))).not.toBeNull()
  })

  it('collects nothing, sends no trace headers to another origin, and has no Session Replay', async () => {
    const { initSentry } = await load('https://key@example.invalid/1', '0.25')
    initSentry(router)
    await started()
    const config = options()
    expect(config).toMatchObject({
      release: expect.stringMatching(/^semestra@/),
      tracesSampleRate: 0.25,
      dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [] },
    })
    expect(config).not.toHaveProperty('replaysSessionSampleRate')
    // Another origin would make every read wait for a CORS preflight (`api.ts`).
    expect(config.tracePropagationTargets).toEqual([])
    config.integrations([])
    expect(sdk.tanstackRouterBrowserTracingIntegration).toHaveBeenCalledWith(
      router,
      expect.anything(),
    )
  })

  it('traces nothing when the sample rate is 0', async () => {
    const { initSentry } = await load('https://key@example.invalid/1', '0')
    initSentry(router)
    await started()
    expect(options()).not.toHaveProperty('tracesSampleRate')
    const names = options()
      .integrations([{ name: 'Console' }, { name: 'Dedupe' }])
      .map((integration: { name: string }) => integration.name)
    expect(names).toEqual(['Dedupe', 'Breadcrumbs'])
  })
})
