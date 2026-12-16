import type {
  FilesItemList,
  ItemOut,
  OrganizeState,
  PendingOrganize,
  PendingOrganizeList,
  ProcessingSummary,
} from '@semestra/api-client'
import {
  filesDocumentReadQueryKey,
  filesItemGetQueryKey,
  filesItemListQueryKey,
  filesOrganizationGetQueryKey,
  filesOrganizationListQueryKey,
  filesProcessingSummaryQueryKey,
} from '@semestra/api-client/react-query'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { COALESCE_MS, connectRealtime } from '@/app/realtime'
import { FakeEventSource } from '@/test-event-source'
import files from './manifest'

afterEach(() => {
  vi.useRealTimers()
})

const row = (id: string, doc_status: ItemOut['doc_status'], updated_at = '2026-12-05T10:00:00Z') =>
  ({ id, course_id: 'a', display_name: id, doc_status, page_count: null, updated_at }) as ItemOut

test('reading a file changes its row in place, and only its pages are fetched again', () => {
  vi.useFakeTimers()
  const queryClient = new QueryClient()
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
  connectRealtime(queryClient, { modules: [files] }, '/stream')
  const list = (course_id: string) =>
    filesItemListQueryKey({ path: { course_id }, query: { recursive: true } })
  const item = filesItemGetQueryKey({ path: { item_id: 'f1' } })
  const pages = filesDocumentReadQueryKey({ path: { item_id: 'f1' } })
  queryClient.setQueryData<FilesItemList>(list('a'), {
    folders: [],
    items: [row('f1', 'pending'), row('f2', 'ready')],
    next_cursor: null,
  })
  queryClient.setQueryData(list('b'), { folders: [], items: [], next_cursor: null })
  queryClient.setQueryData(item, row('f1', 'pending'))
  queryClient.setQueryData(pages, {})
  const source = FakeEventSource.last()
  const status = (doc_status: ItemOut['doc_status'], at: string) =>
    source.emit({
      type: 'files.document.status',
      data: {
        item_id: 'f1',
        course_id: 'a',
        item: { ...row('f1', doc_status, at), page_count: 3 },
      },
    })

  status('processing', '2026-12-05T10:01:00Z')
  vi.advanceTimersByTime(COALESCE_MS)
  expect(
    queryClient.getQueryData<FilesItemList>(list('a'))?.items.map((i) => i.doc_status),
  ).toEqual(['processing', 'ready'])
  expect(queryClient.getQueryData<ItemOut>(item)?.doc_status).toBe('processing')
  expect(invalidate).not.toHaveBeenCalled()

  status('ready', '2026-12-05T10:02:00Z')
  // A late copy of an older state does not undo a newer one.
  status('processing', '2026-12-05T10:01:00Z')
  source.emit({ type: 'files.document.ready', data: { item_id: 'f1', course_id: 'a' } })
  vi.advanceTimersByTime(COALESCE_MS)
  expect(queryClient.getQueryData<ItemOut>(item)).toMatchObject({
    doc_status: 'ready',
    page_count: 3,
  })
  const stale = (key: readonly unknown[]) => queryClient.getQueryState(key)?.isInvalidated
  expect([list('a'), list('b'), item, pages].map(stale)).toEqual([false, false, false, true])
})

test('a list being fetched when the status came gets it once that request is done, with no other request', async () => {
  const queryClient = new QueryClient()
  connectRealtime(queryClient, { modules: [files] }, '/stream')
  const key = filesItemListQueryKey({ path: { course_id: 'a' }, query: { recursive: true } })
  const answers: ((list: FilesItemList) => void)[] = []
  const queryFn = vi.fn<() => Promise<FilesItemList>>(
    () => new Promise((resolve) => answers.push(resolve)),
  )
  const before = { folders: [], items: [row('f1', 'processing')], next_cursor: null }
  const observer = new QueryObserver(queryClient, { queryKey: key, queryFn })
  const stop = observer.subscribe(() => {})
  expect(queryFn).toHaveBeenCalledTimes(1)

  FakeEventSource.last().emit({
    type: 'files.document.status',
    data: { item_id: 'f1', course_id: 'a', item: row('f1', 'ready', '2026-12-05T10:05:00Z') },
  })
  // The request sent before the event answers with the old state, and the event is applied to it.
  answers[0]?.(before)
  await vi.waitFor(() =>
    expect(queryClient.getQueryData<FilesItemList>(key)?.items[0]?.doc_status).toBe('ready'),
  )
  expect(queryFn).toHaveBeenCalledTimes(1)
  stop()
})

test('reading files refetches no organizing; a change to files only the organizing it can change', () => {
  vi.useFakeTimers()
  const queryClient = new QueryClient()
  connectRealtime(queryClient, { modules: [files] }, '/stream')
  const none: OrganizeState = { job: null, plan: null }
  const get = (course_id: string) => filesOrganizationGetQueryKey({ path: { course_id } })
  const list = filesOrganizationListQueryKey({ path: { program_id: 'p1' } })
  queryClient.setQueryData(get('a'), none)
  queryClient.setQueryData(get('b'), { job: null, plan: { moves: [] } } as unknown as OrganizeState)
  queryClient.setQueryData<PendingOrganizeList>(list, { items: [] })
  const stale = () =>
    [get('a'), get('b'), list].map((key) => queryClient.getQueryState(key)?.isInvalidated)
  const source = FakeEventSource.last()

  // A sync reading 300 files: what organizing shows does not depend on what a file says.
  for (let n = 0; n < 300; n++)
    source.emit({ type: 'files.document.ready', data: { item_id: `f${n}`, course_id: 'a' } })
  vi.advanceTimersByTime(COALESCE_MS)
  expect(stale()).toEqual([false, false, false])

  // Moving a file changes a plan that would move it; with nothing to organize there is none,
  // and another course's plan is not about it.
  source.emit({ type: 'files.item.updated', data: { item_id: 'f1', course_id: 'a' } })
  vi.advanceTimersByTime(COALESCE_MS)
  expect(stale()).toEqual([false, false, false])
  source.emit({ type: 'files.item.deleted', data: { item_ids: ['f2'], course_ids: ['a', 'b'] } })
  vi.advanceTimersByTime(COALESCE_MS)
  expect(stale()).toEqual([false, true, false])

  queryClient.setQueryData<PendingOrganizeList>(list, {
    items: [{ course_id: 'b', job: null, count: 3 } as unknown as PendingOrganize],
  })
  source.emit({ type: 'files.folder.updated', data: { folder_id: 'd1', course_id: 'a' } })
  vi.advanceTimersByTime(COALESCE_MS)
  expect(stale()).toEqual([false, true, true])
})

test('files starting to be read refetch the summary only while it shows them all waiting', async () => {
  const queryClient = new QueryClient()
  connectRealtime(queryClient, { modules: [files] }, '/stream')
  const answers: ((summary: ProcessingSummary) => void)[] = []
  const queryFn = vi.fn<() => Promise<ProcessingSummary>>(
    () => new Promise((resolve) => answers.push(resolve)),
  )
  const observer = new QueryObserver(queryClient, {
    queryKey: filesProcessingSummaryQueryKey(),
    queryFn,
  })
  const stop = observer.subscribe(() => {})
  const summary = (waiting: boolean) =>
    ({
      active: 300,
      done: 0,
      succeeded: 0,
      own_active: false,
      waiting,
      failures: [],
    }) as unknown as ProcessingSummary
  const source = FakeEventSource.last()
  const job = (n: number, status: string, progress: number) =>
    source.emit({
      type: 'core.job.progress',
      data: { job_id: `j${n}`, kind: 'files.process_synced', listed: false, status, progress },
    })
  const settle = () => new Promise((resolve) => setTimeout(resolve, COALESCE_MS + 10))

  answers[0]?.(summary(false))
  await vi.waitFor(() => expect(observer.getCurrentResult().data?.waiting).toBe(false))

  // Reading: each next file starting, and its progress, changes nothing the summary shows.
  for (let n = 1; n <= 300; n++) {
    job(n, 'running', 0)
    job(n, 'running', 50)
  }
  await settle()
  expect(queryFn).toHaveBeenCalledTimes(1)

  // A file ending does change it. One starting while that answer is on its way may have
  // started after it was read ("all waiting"): it is fetched once more.
  job(1, 'succeeded', 100)
  await settle()
  expect(queryFn).toHaveBeenCalledTimes(2)
  job(301, 'running', 0)
  await settle()
  answers[1]?.(summary(true))
  await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(3))
  answers[2]?.(summary(true))
  await vi.waitFor(() => expect(observer.getCurrentResult().isFetching).toBe(false))

  // All waiting (held, say): the next one starting is what ends it.
  job(302, 'running', 0)
  await settle()
  expect(queryFn).toHaveBeenCalledTimes(4)
  stop()
})
