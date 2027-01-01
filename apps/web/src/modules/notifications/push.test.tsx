import { http, HttpResponse } from 'msw'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { API, apiError, server } from '@/test-utils'
import { deviceState, enableDevice, showLocal, syncDevice } from './push'

/** The server's push key, and the same bytes as a subscription holds them. */
const KEY = 'aGVsbG8'
const keyBytes = new TextEncoder().encode('hello')

let subscription: object | null
const showNotification = vi.fn<() => Promise<void>>(async () => {})
const pushManager = {
  getSubscription: async () => subscription,
  subscribe: vi.fn<() => Promise<object>>(),
}
const registration = { pushManager, showNotification }
const register = vi.fn<() => Promise<void>>(async () => {})

const subscribed = (key: Uint8Array) => ({
  endpoint: 'https://push.example/1',
  options: { applicationServerKey: key.buffer },
  toJSON: () => ({ keys: { p256dh: 'p', auth: 'a' } }),
  unsubscribe: async () => {
    subscription = null
    return true
  },
})

// A browser that can get notifications (jsdom has no Web Push).
beforeAll(() => {
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register, ready: Promise.resolve(registration) },
  })
  vi.stubGlobal('PushManager', {})
})
afterAll(() => {
  vi.unstubAllGlobals()
  Reflect.deleteProperty(navigator, 'serviceWorker')
})

const notifications = (permission: string) =>
  vi.stubGlobal('Notification', { permission, requestPermission: async () => 'granted' })

beforeEach(() => {
  subscription = null
  server.use(
    http.get(`${API}/me/notifications/config`, () =>
      HttpResponse.json({ public_key: KEY, app_on: false }),
    ),
    http.post(`${API}/me/notifications/devices`, () => HttpResponse.json({})),
  )
})

// First in the file: the module keeps the worker it registered.
test('a worker that failed to register is registered again', async () => {
  notifications('default')
  register.mockRejectedValueOnce(new Error('offline'))
  await syncDevice()
  expect(deviceState()).toBe('off')

  pushManager.subscribe.mockImplementationOnce(async () => (subscription = subscribed(keyBytes)))
  await enableDevice()
  expect(register).toHaveBeenCalledTimes(2)
  expect(deviceState()).toBe('on')
})

test('a subscription that could not be sent again leaves this device on', async () => {
  notifications('granted')
  subscription = subscribed(keyBytes)
  const { status, body } = apiError('common.internal', 500)
  server.use(
    http.post(`${API}/me/notifications/devices`, () => HttpResponse.json(body, { status })),
  )
  await syncDevice()
  expect(deviceState()).toBe('on')
  await showLocal('Focus', 'Done')
  expect(showNotification).toHaveBeenCalled()

  // The server's key changed and no new subscription could be made: there is none to be on with.
  subscription = subscribed(new TextEncoder().encode('older'))
  pushManager.subscribe.mockRejectedValueOnce(new Error('offline'))
  await syncDevice()
  expect(deviceState()).toBe('off')
})
