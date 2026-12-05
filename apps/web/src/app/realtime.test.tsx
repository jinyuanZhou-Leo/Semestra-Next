import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { FakeEventSource } from '@/test-event-source'
import files from '@/modules/files/manifest'
import { CLIENT_ID } from './api'
import type { InvalidationTarget } from './extensions'
import { HOST_REALTIME } from './host/realtime'
import { COALESCE_MS, connectRealtime, type RealtimeConfig } from './realtime'

/** A config of one module, `m`, refetching these targets. */
function only(invalidations: Record<string, InvalidationTarget[]>): RealtimeConfig {
  return { modules: [{ id: 'm', realtimeInvalidations: invalidations }] }
}

function setup(config: RealtimeConfig = only({ 'files.changed': ['coreJobList'] })) {
  const queryClient = new QueryClient()
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
  const close = connectRealtime(queryClient, config, '/stream')
  return { queryClient, invalidate, close, source: FakeEventSource.last() }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

test('refetches the queries mapped to an event type', () => {
  const { queryClient, invalidate, source } = setup()
  expect(source.init).toEqual({ withCredentials: true })
  const jobs = [{ _id: 'coreJobList', baseUrl: 'x' }]
  const other = [{ _id: 'accountProfileGet', baseUrl: 'x' }]
  queryClient.setQueryData(jobs, 1)
  queryClient.setQueryData(other, 2)

  source.emit({ type: 'files.changed', data: {} })
  vi.advanceTimersByTime(COALESCE_MS)
  expect(queryClient.getQueryState(jobs)?.isInvalidated).toBe(true)
  expect(queryClient.getQueryState(other)?.isInvalidated).toBe(false)

  source.emit({ type: 'unknown.event', data: {} })
  vi.advanceTimersByTime(COALESCE_MS)
  expect(invalidate).toHaveBeenCalledTimes(1)
})

test('a burst of events is one refetch that keeps requests already in flight', () => {
  const { invalidate, source } = setup(
    only({ a: ['coreJobList'], b: ['coreJobGet'], c: ['coreJobList'] }),
  )
  for (const type of ['a', 'b', 'c']) source.emit({ type, data: {} })
  expect(invalidate).not.toHaveBeenCalled()
  vi.advanceTimersByTime(COALESCE_MS)
  expect(invalidate).toHaveBeenCalledTimes(1)
  expect(invalidate.mock.calls[0]?.[1]).toEqual({ cancelRefetch: false })
})

test('a query fetching when its data changed is refetched once more after that request', async () => {
  vi.useRealTimers()
  const { queryClient, source } = setup()
  const answers: ((n: number) => void)[] = []
  const queryFn = vi.fn<() => Promise<number>>(
    () => new Promise((resolve) => answers.push(resolve)),
  )
  const observer = new QueryObserver(queryClient, {
    queryKey: [{ _id: 'coreJobList', baseUrl: 'x' }],
    queryFn,
  })
  const stop = observer.subscribe(() => {})
  expect(queryFn).toHaveBeenCalledTimes(1)

  // Two events while the first request is on its way: it is kept, and one more follows it.
  source.emit({ type: 'files.changed', data: {} })
  await new Promise((resolve) => setTimeout(resolve, COALESCE_MS + 10))
  source.emit({ type: 'files.changed', data: {} })
  await new Promise((resolve) => setTimeout(resolve, COALESCE_MS + 10))
  expect(queryFn).toHaveBeenCalledTimes(1)
  answers[0]?.(299)
  await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(2))
  answers[1]?.(300)
  await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe(300))
  expect(queryFn).toHaveBeenCalledTimes(2)
  stop()
})

test('a function target refetches only the queries of the ids in the event', () => {
  const { queryClient, source } = setup(
    only({
      'grading.changed': [(d) => [{ _id: 'gradebookGet', path: { course_id: d.course_id } }]],
    }),
  )
  const mine = [{ _id: 'gradebookGet', baseUrl: 'x', path: { course_id: 'c1' } }]
  const other = [{ _id: 'gradebookGet', baseUrl: 'x', path: { course_id: 'c2' } }]
  queryClient.setQueryData(mine, 1)
  queryClient.setQueryData(other, 2)
  source.emit({ type: 'grading.changed', data: { course_id: 'c1' } })
  vi.advanceTimersByTime(COALESCE_MS)
  expect(queryClient.getQueryState(mine)?.isInvalidated).toBe(true)
  expect(queryClient.getQueryState(other)?.isInvalidated).toBe(false)
})

test("a module skips only the echoes of this tab's requests to itself that it opted out of", () => {
  const list = [{ _id: 'aList', baseUrl: 'x' }]
  const other = [{ _id: 'bList', baseUrl: 'x' }]
  const { queryClient, source } = setup({
    modules: [
      {
        id: 'a',
        realtimeInvalidations: { 'cal.changed': ['aList'], shared: ['aList'] },
        realtimeSkipOwn: ['cal.changed'],
      },
      { id: 'b', realtimeInvalidations: { 'cal.changed': ['bList'] } },
    ],
  })
  const stale = (key: unknown[]) => queryClient.getQueryState(key)?.isInvalidated ?? false
  const emit = (type: string, origin?: string, origin_module?: string) => {
    queryClient.setQueryData(list, 1)
    queryClient.setQueryData(other, 1)
    source.emit({ type, data: {}, origin, origin_module })
    vi.advanceTimersByTime(COALESCE_MS)
    return [stale(list), stale(other)]
  }
  // Its own write: whatever the event is called, it already refreshed its queries.
  expect(emit('cal.changed', CLIENT_ID, 'a')).toEqual([false, true])
  // Another module's write in this tab, another tab, an event it did not opt out of: refetched.
  expect(emit('cal.changed', CLIENT_ID, 'b')).toEqual([true, true])
  expect(emit('cal.changed', 'another-tab', 'a')).toEqual([true, true])
  expect(emit('shared', CLIENT_ID, 'a')).toEqual([true, false])
})

test('a reconnect refetches nothing; a resync refetches everything; closing stops', () => {
  const { invalidate, close, source } = setup()
  source.open()
  source.open()
  vi.advanceTimersByTime(COALESCE_MS)
  expect(invalidate).not.toHaveBeenCalled()
  source.emit({ type: 'core.resync', data: {} })
  vi.advanceTimersByTime(COALESCE_MS)
  expect(invalidate).toHaveBeenLastCalledWith(undefined, { cancelRefetch: false })
  source.emit({ type: 'files.changed', data: {} })
  close()
  vi.advanceTimersByTime(COALESCE_MS)
  expect(invalidate).toHaveBeenCalledTimes(1)
  expect(source.closed).toBe(true)
})

test('the config is read per event, so it can change without reconnecting', () => {
  let config: RealtimeConfig = { modules: [] }
  const queryClient = new QueryClient()
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
  connectRealtime(queryClient, () => config, '/stream')
  const source = FakeEventSource.last()
  source.emit({ type: 'plugin.thing', data: {} })
  config = only({ 'plugin.thing': ['coreJobList'] })
  source.emit({ type: 'plugin.thing', data: {} })
  vi.advanceTimersByTime(COALESCE_MS)
  expect(invalidate).toHaveBeenCalledTimes(1)
})

test('job progress patches cached jobs and refetches only on status changes', () => {
  const { queryClient, invalidate, source } = setup({ modules: HOST_REALTIME })
  const job = {
    id: 'j1',
    status: 'running',
    progress: 10,
    step: 'a',
    step_current: null,
    step_total: null,
  }
  const list = [{ _id: 'coreJobList', baseUrl: 'x' }]
  const get = [{ _id: 'coreJobGet', baseUrl: 'x', path: { job_id: 'j1' } }]
  const other = [{ _id: 'coreJobGet', baseUrl: 'x', path: { job_id: 'j2' } }]
  queryClient.setQueryData(list, { items: [job], next_cursor: null })
  queryClient.setQueryData(get, job)
  queryClient.setQueryData(other, { ...job, id: 'j2' })
  const event = {
    job_id: 'j1',
    kind: 'k',
    listed: true,
    status: 'running',
    progress: 55,
    step: 'b',
    step_current: 2,
    step_total: 9,
  }

  source.emit({ type: 'core.job.progress', data: event })
  vi.advanceTimersByTime(COALESCE_MS)
  expect(queryClient.getQueryData(get)).toMatchObject({ progress: 55, step: 'b', step_current: 2 })
  expect(queryClient.getQueryData(get)).not.toHaveProperty('listed')
  expect(queryClient.getQueryData(list)).toMatchObject({ items: [{ progress: 55 }] })
  expect(queryClient.getQueryData(other)).toMatchObject({ progress: 10 })
  expect(invalidate).not.toHaveBeenCalled()

  source.emit({ type: 'core.job.progress', data: { ...event, status: 'succeeded' } })
  vi.advanceTimersByTime(COALESCE_MS)
  expect(queryClient.getQueryState(list)?.isInvalidated).toBe(true)
  expect(queryClient.getQueryState(get)?.isInvalidated).toBe(true)
  expect(queryClient.getQueryState(other)?.isInvalidated).toBe(false)
})

test('a job the list does not show updates its own query only, and a new listed one refetches the list', () => {
  const { queryClient, invalidate, source } = setup({ modules: HOST_REALTIME })
  const list = [{ _id: 'coreJobList', baseUrl: 'x' }]
  const get = [{ _id: 'coreJobGet', baseUrl: 'x', path: { job_id: 'j1' } }]
  queryClient.setQueryData(list, { items: [], next_cursor: null })
  queryClient.setQueryData(get, { id: 'j1', status: 'running', progress: 0 })
  const event = { job_id: 'j1', kind: 'files.process', listed: false, status: 'running' }

  for (const progress of [10, 20, 30]) {
    source.emit({ type: 'core.job.progress', data: { ...event, progress } })
    vi.advanceTimersByTime(COALESCE_MS)
  }
  expect(queryClient.getQueryData(get)).toMatchObject({ progress: 30 })
  expect(invalidate).not.toHaveBeenCalled()

  source.emit({ type: 'core.job.progress', data: { ...event, job_id: 'j2', listed: true } })
  vi.advanceTimersByTime(COALESCE_MS)
  expect(queryClient.getQueryState(list)?.isInvalidated).toBe(true)
})

test('an event a module names drops its kept reads: they start over instead of showing what was', async () => {
  const { queryClient, source } = setup({
    modules: [],
    kept: [
      {
        operations: ['lmsAssignmentList'],
        dropOn: { 'lms.course.linked': (d) => [{ path: { course_id: d.course_id } }] },
      },
    ],
  })
  const relinked = [{ _id: 'lmsAssignmentList', baseUrl: 'x', path: { course_id: 'c1' } }]
  const other = [{ _id: 'lmsAssignmentList', baseUrl: 'x', path: { course_id: 'c2' } }]
  const unkept = [{ _id: 'gradebookGet', baseUrl: 'x', path: { course_id: 'c1' } }]
  for (const key of [relinked, other, unkept]) queryClient.setQueryData(key, 1)

  // This tab's own change counts too: the old course's content must not flash by.
  source.emit({ type: 'lms.course.linked', data: { course_id: 'c1' }, origin: CLIENT_ID })
  await vi.waitFor(() => expect(queryClient.getQueryData(relinked)).toBeUndefined())
  expect(queryClient.getQueryData(other)).toBe(1)
  expect(queryClient.getQueryData(unkept)).toBe(1)
})

test('a file changing refetches the organizing under way only while there is some', () => {
  const { queryClient, source } = setup({ modules: [files] })
  const list = [{ _id: 'filesOrganizationList', baseUrl: 'x', path: { program_id: 'p1' } }]
  queryClient.setQueryData(list, { items: [] })
  source.emit({ type: 'files.item.updated', data: { item_id: 'i1', course_id: 'c1' } })
  vi.advanceTimersByTime(COALESCE_MS)
  expect(queryClient.getQueryState(list)?.isInvalidated).toBe(false)

  queryClient.setQueryData(list, { items: [{ course_id: 'c1', job: null, count: 3 }] })
  source.emit({ type: 'files.item.updated', data: { item_id: 'i1', course_id: 'c1' } })
  vi.advanceTimersByTime(COALESCE_MS)
  expect(queryClient.getQueryState(list)?.isInvalidated).toBe(true)
})

test('progress of a job the list does not show costs no request, even while the list loads', async () => {
  vi.useRealTimers()
  const queryClient = new QueryClient()
  connectRealtime(queryClient, { modules: HOST_REALTIME }, '/stream')
  const answers: ((page: unknown) => void)[] = []
  const queryFn = vi.fn<() => Promise<unknown>>(
    () => new Promise((resolve) => answers.push(resolve)),
  )
  const observer = new QueryObserver(queryClient, {
    queryKey: [{ _id: 'coreJobList', baseUrl: 'x' }],
    queryFn,
  })
  const stop = observer.subscribe(() => {})
  const source = FakeEventSource.last()
  const event = { job_id: 'j1', kind: 'files.process', listed: false, status: 'running' }
  for (const progress of [10, 20, 30]) {
    source.emit({ type: 'core.job.progress', data: { ...event, progress } })
    await new Promise((resolve) => setTimeout(resolve, COALESCE_MS + 10))
  }
  answers[0]?.({ items: [], next_cursor: null })
  for (const progress of [40, 50]) {
    source.emit({ type: 'core.job.progress', data: { ...event, progress } })
    await new Promise((resolve) => setTimeout(resolve, COALESCE_MS + 10))
  }
  expect(queryFn).toHaveBeenCalledTimes(1)
  stop()
})
