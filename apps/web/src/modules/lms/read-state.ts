import type {
  AnnouncementList,
  CourseAnnouncement,
  TermAnnouncementList,
} from '@semestra/api-client'
import { lmsAnnouncementMarkRead } from '@semestra/api-client'
import { lmsAnnouncementListQueryKey } from '@semestra/api-client/react-query'
import { type QueryClient, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { markUpToDate } from '@/app/own-requests'

/**
 * Changes one announcement in the course's and the terms' lists the pages, cards and the Canvas
 * tab read (a read mark, a flag, the to-do made from it), without refetching them.
 */
export function patchAnnouncement(
  queryClient: QueryClient,
  courseId: string,
  id: string,
  patch: Partial<CourseAnnouncement>,
) {
  const apply = (items: CourseAnnouncement[]) =>
    items.map((a) => (a.course_id === courseId && a.external_id === id ? { ...a, ...patch } : a))
  queryClient.setQueriesData<AnnouncementList>(
    { queryKey: lmsAnnouncementListQueryKey({ path: { course_id: courseId } }) },
    (list) => list && { ...list, items: apply(list.items) },
  )
  queryClient.setQueriesData<TermAnnouncementList>(
    { queryKey: [{ _id: 'lmsTermAnnouncementList' }] },
    (list) => list && { ...list, items: apply(list.items) },
  )
}

/** After the answer: the lists already show what the request changed (`patchAnnouncement`). */
export function markAnnouncementsUpToDate(queryClient: QueryClient, courseId: string) {
  markUpToDate(queryClient, {
    queryKey: lmsAnnouncementListQueryKey({ path: { course_id: courseId } }),
  })
  markUpToDate(queryClient, { queryKey: [{ _id: 'lmsTermAnnouncementList' }] })
}

/**
 * Opening an unread announcement marks it read (M09 §4.3: in the app, and on the platform when
 * the user allows writes). The course's and the terms' lists (pages, cards, the Canvas tab) drop
 * the mark at once; the 公告 tabs' counts refetch.
 */
export function useMarkRead(courseId: string | undefined, id: string | undefined, unread: boolean) {
  const queryClient = useQueryClient()
  useEffect(() => {
    if (!courseId || !id || !unread) return
    patchAnnouncement(queryClient, courseId, id, { unread: false })
    lmsAnnouncementMarkRead({ path: { course_id: courseId, announcement_id: id } }).then(
      () => {
        markAnnouncementsUpToDate(queryClient, courseId)
        return queryClient.invalidateQueries({ queryKey: [{ _id: 'lmsAnnouncementUnread' }] })
      },
      // Best effort: the announcement is open either way; the next refetch shows it unread.
      () => {},
    )
  }, [courseId, id, unread, queryClient])
}
