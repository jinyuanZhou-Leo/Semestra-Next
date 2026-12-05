import type { FilesItemList, ItemOut } from '@semestra/api-client'
import {
  filesDocumentReadQueryKey,
  filesItemGetQueryKey,
  filesItemListQueryKey,
} from '@semestra/api-client/react-query'
import { QueryClient } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { COALESCE_MS, connectRealtime } from '@/app/realtime'
import { FakeEventSource } from '@/test-event-source'
import files from './manifest'

afterEach(() => {
  vi.useRealTimers()
})

const row = (id: string, doc_status: ItemOut['doc_status']) =>
  ({ id, course_id: 'a', display_name: id, doc_status, page_count: null }) as ItemOut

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
  const status = (doc_status: ItemOut['doc_status']) =>
    source.emit({
      type: 'files.document.status',
      data: { item_id: 'f1', course_id: 'a', item: { ...row('f1', doc_status), page_count: 3 } },
    })

  status('processing')
  vi.advanceTimersByTime(COALESCE_MS)
  expect(
    queryClient.getQueryData<FilesItemList>(list('a'))?.items.map((i) => i.doc_status),
  ).toEqual(['processing', 'ready'])
  expect(queryClient.getQueryData<ItemOut>(item)?.doc_status).toBe('processing')
  expect(invalidate).not.toHaveBeenCalled()

  status('ready')
  source.emit({ type: 'files.document.ready', data: { item_id: 'f1', course_id: 'a' } })
  vi.advanceTimersByTime(COALESCE_MS)
  expect(queryClient.getQueryData<ItemOut>(item)).toMatchObject({
    doc_status: 'ready',
    page_count: 3,
  })
  const stale = (key: readonly unknown[]) => queryClient.getQueryState(key)?.isInvalidated
  expect([list('a'), list('b'), item, pages].map(stale)).toEqual([false, false, false, true])
})
