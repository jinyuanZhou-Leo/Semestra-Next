import {
  filesItemListQueryKey,
  filesUsageGetQueryKey,
  lmsCourseLinkGetQueryKey,
} from '@semestra/api-client/react-query'
import { QueryClient } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { COALESCE_MS, connectRealtime } from '@/app/realtime'
import lms from '@/modules/lms/manifest'
import { FakeEventSource } from '@/test-event-source'
import files from './manifest'

afterEach(() => {
  vi.useRealTimers()
})

test("another tab's rename or pin refetches the file's lists, not the storage used or the source's counts", () => {
  vi.useFakeTimers()
  const queryClient = new QueryClient()
  connectRealtime(queryClient, { modules: [files, lms] }, '/stream')
  const keys = {
    list: filesItemListQueryKey({ path: { course_id: 'a' }, query: { recursive: true } }),
    usage: filesUsageGetQueryKey(),
    materials: lmsCourseLinkGetQueryKey({ path: { course_id: 'a' } }),
  }
  const updated = (fields?: string[]) => {
    for (const key of Object.values(keys)) queryClient.setQueryData(key, {})
    FakeEventSource.last().emit({
      type: 'files.item.updated',
      data: { item_id: 'f1', course_id: 'a', sourced: true, ...(fields ? { fields } : {}) },
    })
    vi.advanceTimersByTime(COALESCE_MS)
    return Object.fromEntries(
      Object.entries(keys).map(([name, key]) => [
        name,
        queryClient.getQueryState(key)?.isInvalidated,
      ]),
    )
  }

  expect(updated(['display_name'])).toEqual({ list: true, usage: false, materials: false })
  expect(updated(['pinned'])).toEqual({ list: true, usage: false, materials: false })
  // Without `fields` (its source's new version, its copy) anything may have changed.
  expect(updated()).toEqual({ list: true, usage: true, materials: true })
})
