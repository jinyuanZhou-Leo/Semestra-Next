import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { FakeEventSource } from '@/test-event-source'
import { save } from '@/modules/desktop/save'
import { newQueryClient } from '@/test-utils'
import { openEventStream } from './event-stream'
import { createHub, REOPEN_MS, RESYNC } from './event-stream-hub'

/** jsdom has no shared workers: this one runs the real hub, one for each name, in the page. */
class FakeSharedWorker {
  static hubs = new Map<string, ReturnType<typeof createHub>>()
  static last: FakeSharedWorker
  onerror: (() => void) | null = null
  port: MessagePort

  constructor(_url: URL, { name = '' }: WorkerOptions) {
    const hub = FakeSharedWorker.hubs.get(name) ?? createHub()
    FakeSharedWorker.hubs.set(name, hub)
    type End = { onmessage: ((event: { data: unknown }) => void) | null }
    const tab: End & Record<string, unknown> = { onmessage: null, close: () => undefined }
    const inWorker: End & Record<string, unknown> = { onmessage: null }
    tab.postMessage = (data: unknown) => inWorker.onmessage?.({ data })
    inWorker.postMessage = (data: unknown) => tab.onmessage?.({ data })
    hub(inWorker as unknown as MessagePort)
    this.port = tab as unknown as MessagePort
    FakeSharedWorker.last = this
  }
}

const closes: (() => void)[] = []
/** A tab listening; it stops with the test. */
function join(account: string, onMessage: (data: string) => void) {
  const close = openEventStream('/stream', account, onMessage)
  closes.push(close)
  return close
}

const open = () => FakeEventSource.instances.filter((source) => !source.closed)

beforeEach(() => {
  FakeEventSource.instances = []
  FakeSharedWorker.hubs.clear()
  vi.stubGlobal('SharedWorker', FakeSharedWorker)
})
afterEach(() => {
  for (const close of closes.splice(0)) close()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

test("an account's tabs share one connection, closed with the last of them", () => {
  const [first, second] = [vi.fn<(data: string) => void>(), vi.fn<(data: string) => void>()]
  const closeFirst = join('ann', first)
  const closeSecond = join('ann', second)
  expect(open()).toHaveLength(1)
  expect(open()[0]!.init).toEqual({ withCredentials: true })

  open()[0]!.emit({ type: 'a' })
  expect(first).toHaveBeenCalledWith('{"type":"a"}')
  expect(second).toHaveBeenCalledWith('{"type":"a"}')

  closeFirst()
  open()[0]!.emit({ type: 'b' })
  expect(first).toHaveBeenCalledTimes(1)
  expect(second).toHaveBeenCalledTimes(2)
  closeSecond()
  expect(open()).toHaveLength(0)
})

test('the tabs of another account do not get its messages', () => {
  const [ann, bob] = [vi.fn<(data: string) => void>(), vi.fn<(data: string) => void>()]
  join('ann', ann)
  const [annSource] = open()
  join('bob', bob)
  annSource!.emit({ type: 'a' })
  expect(ann).toHaveBeenCalledTimes(1)
  expect(bob).not.toHaveBeenCalled()
})

test.each(['shared', 'own'])('a refused %s connection is opened again, then refetches', (kind) => {
  vi.useFakeTimers()
  if (kind === 'own') vi.stubGlobal('SharedWorker', undefined)
  const onMessage = vi.fn<(data: string) => void>()
  const close = join('ann', onMessage)
  FakeEventSource.last().open()
  FakeEventSource.last().refuse()
  vi.advanceTimersByTime(REOPEN_MS)
  // Still signed out: asked for again later.
  FakeEventSource.last().refuse()
  expect(open()).toHaveLength(0)
  vi.advanceTimersByTime(REOPEN_MS)
  expect(open()).toHaveLength(1)
  expect(onMessage).not.toHaveBeenCalled()
  open()[0]!.open()
  expect(onMessage).toHaveBeenCalledExactlyOnceWith(RESYNC)
  open()[0]!.emit({ type: 'a' })
  expect(onMessage).toHaveBeenLastCalledWith('{"type":"a"}')

  FakeEventSource.last().refuse()
  close()
  vi.advanceTimersByTime(REOPEN_MS)
  expect(open()).toHaveLength(0)
})

test('a page the desktop app asks to save keeps getting updates', async () => {
  const onMessage = vi.fn<(data: string) => void>()
  join('ann', onMessage)
  await save(newQueryClient())
  expect(open()).toHaveLength(1)
  open()[0]!.emit({ type: 'a' })
  expect(onMessage).toHaveBeenCalledExactlyOnceWith('{"type":"a"}')
})

test('a page kept for "back" leaves, then joins again and refetches', () => {
  const onMessage = vi.fn<(data: string) => void>()
  join('ann', onMessage)
  window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
  expect(open()).toHaveLength(0)
  window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  expect(open()).toHaveLength(1)
  expect(onMessage).toHaveBeenCalledExactlyOnceWith(RESYNC)
})

test('a tab that cannot load the shared worker has a connection of its own', () => {
  // The worker's file is gone (a new version was deployed): nothing answers on the port.
  const silent = vi.fn<ReturnType<typeof createHub>>(() => () => undefined)
  FakeSharedWorker.hubs.set('ann', silent)
  const onMessage = vi.fn<(data: string) => void>()
  const close = join('ann', onMessage)
  expect(open()).toHaveLength(0)
  FakeSharedWorker.last.onerror!()
  open()[0]!.emit({ type: 'a' })
  expect(onMessage).toHaveBeenCalledExactlyOnceWith('{"type":"a"}')
  close()
  expect(open()).toHaveLength(0)
})
