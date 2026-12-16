import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { FakeEventSource } from '@/test-event-source'
import lms from '@/modules/lms/manifest'
import { courseLinkTargets, invalidateTargets } from '@/modules/lms/queries'
import type { InvalidationTarget } from './extensions'
import { HOST_REALTIME } from './host/realtime'
import { markUpToDate, requestAnswered, requestSent } from './own-requests'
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
      'grading.changed': [
        (d) => [{ _id: 'gradingGradebookGet', path: { course_id: d.course_id } }],
      ],
    }),
  )
  const mine = [{ _id: 'gradingGradebookGet', baseUrl: 'x', path: { course_id: 'c1' } }]
  const other = [{ _id: 'gradingGradebookGet', baseUrl: 'x', path: { course_id: 'c2' } }]
  queryClient.setQueryData(mine, 1)
  queryClient.setQueryData(other, 2)
  source.emit({ type: 'grading.changed', data: { course_id: 'c1' } })
  vi.advanceTimersByTime(COALESCE_MS)
  expect(queryClient.getQueryState(mine)?.isInvalidated).toBe(true)
  expect(queryClient.getQueryState(other)?.isInvalidated).toBe(false)
})

/** Two cached reads, `coreJobList` and `coreStorageGet`, both refetched by `x.changed`. */
function echoSetup() {
  const ctx = setup(only({ 'x.changed': ['coreJobList', 'coreStorageGet'] }))
  const jobs = [{ _id: 'coreJobList', baseUrl: 'x' }]
  const storage = [{ _id: 'coreStorageGet', baseUrl: 'x' }]
  ctx.queryClient.setQueryData(jobs, 1)
  ctx.queryClient.setQueryData(storage, 1)
  const stale = () =>
    [jobs, storage].map((key) => ctx.queryClient.getQueryState(key)?.isInvalidated ?? false)
  /** A fetch of `key` starting now, as a mutation's own refetch would; settled by the test. */
  const fetch = (key: unknown[]) => {
    let settle!: { ok: () => void; fail: () => void }
    const done = ctx.queryClient
      .fetchQuery({
        queryKey: key,
        queryFn: () =>
          new Promise<number>((resolve, reject) => {
            settle = { ok: () => resolve(2), fail: () => reject(new Error('500')) }
          }),
        retry: false,
        staleTime: 0,
      })
      .catch(() => {})
    return { ...settle, done }
  }
  /** A fetch of `key` that succeeds now. */
  const fetched = async (key: unknown[]) => {
    const f = fetch(key)
    f.ok()
    await f.done
  }
  /** An event of `x.changed`, with time for it to be applied. */
  const emit = async (origin?: string) => {
    source.emit({ type: 'x.changed', data: {}, origin })
    await vi.advanceTimersByTimeAsync(COALESCE_MS)
  }
  const { source } = ctx
  return { ...ctx, jobs, storage, stale, fetch, fetched, emit }
}

let requests = 0
/** A request of this tab, sent now: its id. */
function send(): string {
  requests += 1
  const id = `req-${requests}`
  requestSent(id)
  return id
}

test("this tab's change refetches only what was not fetched again since its answer", async () => {
  const { jobs, stale, fetched, emit } = echoSetup()
  const id = send()
  requestAnswered(id)
  // The mutation refetched the jobs on success, not the storage.
  await fetched(jobs)
  await emit(id)
  expect(stale()).toEqual([false, true])
})

test('an event that comes before the answer to its request waits for it', async () => {
  const { jobs, stale, fetched, emit } = echoSetup()
  const id = send()
  await emit(id)
  expect(stale()).toEqual([false, false])
  requestAnswered(id)
  await fetched(jobs)
  await vi.advanceTimersByTimeAsync(COALESCE_MS)
  expect(stale()).toEqual([false, true])
})

test('a fetch that started before the answer may not have the change: it is refetched', async () => {
  const { jobs, stale, fetch, emit } = echoSetup()
  const id = send()
  const early = fetch(jobs)
  requestAnswered(id)
  early.ok()
  await early.done
  await emit(id)
  expect(stale()).toEqual([true, true])
})

// Review of #678: a fetch counted when it started, so one that failed or was cancelled after
// the answer hid the change until the data went stale.
test('a fetch after the answer that fails or is cancelled does not count as read', async () => {
  const { queryClient, jobs, storage, stale, fetch, emit } = echoSetup()
  const id = send()
  requestAnswered(id)
  const failed = fetch(jobs)
  failed.fail()
  await failed.done
  void fetch(storage)
  await queryClient.cancelQueries({ queryKey: storage })
  await emit(id)
  expect(stale()).toEqual([true, true])
})

test('a fetch after the answer still on its way is waited for: refetched only if it fails', async () => {
  const { jobs, storage, stale, fetch, emit } = echoSetup()
  const id = send()
  requestAnswered(id)
  const ok = fetch(jobs)
  const failing = fetch(storage)
  await emit(id)
  expect(stale()).toEqual([false, false])
  ok.ok()
  failing.fail()
  await Promise.all([ok.done, failing.done])
  await vi.advanceTimersByTimeAsync(0)
  expect(stale()).toEqual([false, true])
})

test('an answer written into the cache counts only for the request it answered', async () => {
  const { queryClient, stale, emit } = echoSetup()
  const id = send()
  requestAnswered(id)
  markUpToDate(queryClient, id, { queryKey: [{ _id: 'coreStorageGet' }] })
  await emit(id)
  expect(stale()).toEqual([true, false])
})

// Review of #678: one save marking every board up to date hid another request's change whose
// event came later (a card moved, then a card's settings saved).
test("marking one request's answer does not hide an earlier request's change", async () => {
  const { queryClient, stale, emit } = echoSetup()
  const moved = send()
  requestAnswered(moved)
  const saved = send()
  requestAnswered(saved)
  markUpToDate(queryClient, saved, { queryKey: [{ _id: 'coreStorageGet' }] })
  await emit(moved)
  expect(stale()).toEqual([true, true])
})

test("another tab's, Sem's or a forgotten request's change refetches everything it names", async () => {
  const { jobs, storage, stale, fetched, emit } = echoSetup()
  const id = send()
  requestAnswered(id)
  for (const origin of ['req-of-another-tab', undefined]) {
    await fetched(jobs)
    await fetched(storage)
    await emit(origin)
    expect(stale()).toEqual([true, true])
  }
})

// Review 2026-12-11 (10b): linking a course in settings fetched each of its reads twice, once on
// the mutation's success and again on its own `lms.course.linked`.
test('linking a course fetches each read it changes once, whenever its event arrives', async () => {
  for (const eventFirst of [true, false]) {
    const { queryClient, source, close } = setup({ modules: [lms] })
    const reads = [
      { _id: 'lmsCourseLinkGet', baseUrl: 'x', path: { course_id: 'c1' } },
      { _id: 'lmsCourseLinkList', baseUrl: 'x', path: { program_id: 'p1' } },
      { _id: 'lmsSyncStatus', baseUrl: 'x', path: { program_id: 'p1' } },
    ]
    const queryFn = vi.fn<() => Promise<number>>(() => Promise.resolve(1))
    const stops = reads.map((key) =>
      new QueryObserver(queryClient, { queryKey: [key], queryFn }).subscribe(() => {}),
    )
    await vi.advanceTimersByTimeAsync(0)
    queryFn.mockClear()

    const id = send()
    const linked = () =>
      source.emit({
        type: 'lms.course.linked',
        data: { course_id: 'c1', program_id: 'p1' },
        origin: id,
      })
    if (eventFirst) linked()
    requestAnswered(id)
    // What `useLinkCourse` does once the link is set.
    void invalidateTargets(queryClient, courseLinkTargets('c1', 'p1'))
    if (!eventFirst) linked()
    await vi.advanceTimersByTimeAsync(COALESCE_MS * 2)
    expect(queryFn).toHaveBeenCalledTimes(reads.length)
    for (const stop of stops) stop()
    close()
  }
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
  const unkept = [{ _id: 'gradingGradebookGet', baseUrl: 'x', path: { course_id: 'c1' } }]
  for (const key of [relinked, other, unkept]) queryClient.setQueryData(key, 1)

  // This tab's own change counts too: the old course's content must not flash by.
  const id = send()
  requestAnswered(id)
  source.emit({ type: 'lms.course.linked', data: { course_id: 'c1' }, origin: id })
  await vi.waitFor(() => expect(queryClient.getQueryData(relinked)).toBeUndefined())
  expect(queryClient.getQueryData(other)).toBe(1)
  expect(queryClient.getQueryData(unkept)).toBe(1)
})

test('an update that leaves a cached query as it was does not make it look freshly fetched', () => {
  const { queryClient, source } = setup({ modules: HOST_REALTIME })
  const list = [{ _id: 'coreJobList', baseUrl: 'x' }]
  queryClient.setQueryData(list, { items: [], next_cursor: null })
  void queryClient.invalidateQueries({ queryKey: list })
  const before = queryClient.getQueryState(list)
  vi.advanceTimersByTime(60_000)

  // Progress of a job the list does not have: the list is left as it was, still to be fetched.
  const event = { job_id: 'j1', kind: 'files.process', listed: false, status: 'running' }
  source.emit({ type: 'core.job.progress', data: { ...event, progress: 40 } })
  vi.advanceTimersByTime(COALESCE_MS)
  expect(queryClient.getQueryState(list)).toMatchObject({
    isInvalidated: true,
    dataUpdatedAt: before?.dataUpdatedAt,
  })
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
