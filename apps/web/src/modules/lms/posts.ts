import type { Course, CourseAnnouncement } from '@semestra/api-client'
import {
  academicsCourseGetOptions,
  lmsAnnouncementListOptions,
  lmsCourseLinkGetOptions,
  lmsTermAnnouncementListOptions,
} from '@semestra/api-client/react-query'
import { type QueryClient, useQuery } from '@tanstack/react-query'
import type { Scope } from '@/app/extensions'
import { courseListOptions, useCourse, useCourses } from '@/modules/academics/queries'

/** An announcement with the course it was posted in. */
export type Post = { item: CourseAnnouncement; course: Course }

/** How long a course's platform link stays fresh: the card and its prefetch share it. */
const LINK_STALE = 60_000

/** The announcements card's data (`CardContribution.prefetch`), what `useAnnouncements` reads. */
export function prefetchAnnouncements(scope: Scope, queryClient: QueryClient) {
  if (scope.kind === 'course') {
    const path = { course_id: scope.courseId }
    void queryClient.prefetchQuery(academicsCourseGetOptions({ path }))
    // Only a linked course has announcements of its own.
    void queryClient
      .fetchQuery({ ...lmsCourseLinkGetOptions({ path }), staleTime: LINK_STALE })
      .then((link) =>
        link.link ? queryClient.prefetchQuery(lmsAnnouncementListOptions({ path })) : undefined,
      )
      .catch(() => undefined)
  } else if (scope.kind === 'term') {
    void queryClient.prefetchQuery(courseListOptions(scope.programId, scope.termId))
    void queryClient.prefetchQuery(
      lmsTermAnnouncementListOptions({ path: { term_id: scope.termId } }),
    )
  }
}

/**
 * The announcements of a course, or of every linked course of a term, newest first, as the sync
 * stored them (M09 §4.7): the 公告 page and the card read the same queries. The server answers
 * from its own copy, so they keep the app's defaults; the sync's events refresh them.
 */
export function useAnnouncements(scope: Scope) {
  const courseId = scope.kind === 'course' ? scope.courseId : ''
  const termId = scope.kind === 'term' ? scope.termId : ''
  const courseQuery = useCourse(courseId, { enabled: courseId !== '' })
  const course = courseQuery.data
  const link = useQuery({
    ...lmsCourseLinkGetOptions({ path: { course_id: courseId } }),
    enabled: courseId !== '',
    staleTime: LINK_STALE,
  })
  const linked = Boolean(link.data?.link)
  const own = useQuery({
    ...lmsAnnouncementListOptions({ path: { course_id: courseId } }),
    enabled: courseId !== '' && linked,
  })
  const courseList = useCourses(scope.programId, termId || undefined, {
    enabled: termId !== '',
  })
  const courses = courseList.data?.items
  const termList = useQuery({
    ...lmsTermAnnouncementListOptions({ path: { term_id: termId } }),
    enabled: termId !== '',
  })
  if (courseId) {
    return {
      rows: course ? (own.data?.items ?? []).map((item) => ({ item, course })) : [],
      courses: course ? [course] : [],
      linked,
      notRead: own.data?.not_read ?? null,
      loading: link.isPending || (linked && own.isPending) || !course,
      ...readFailure([courseQuery, link, own]),
    }
  }
  const byId = new Map((courses ?? []).map((c) => [c.id, c]))
  const rows = (termList.data?.items ?? []).flatMap((item): Post[] => {
    const c = byId.get(item.course_id)
    return c ? [{ item, course: c }] : []
  })
  const linkedCourses = (termList.data?.linked_course_ids ?? []).flatMap((id) => {
    const c = byId.get(id)
    return c ? [c] : []
  })
  return {
    rows,
    courses: linkedCourses,
    linked: linkedCourses.length > 0,
    notRead: termList.data?.not_read ?? null,
    loading: termList.isPending || !courses,
    ...readFailure([courseList, termList]),
  }
}

/** Whether any of these reads failed with nothing to show for it, why, and how to try again. */
function readFailure(
  queries: { isError: boolean; data: unknown; error: unknown; refetch: () => unknown }[],
) {
  const failed = queries.filter((q) => q.isError && q.data === undefined)
  return {
    failed: failed.length > 0,
    error: failed[0]?.error,
    retry: () => failed.forEach((q) => void q.refetch()),
  }
}
