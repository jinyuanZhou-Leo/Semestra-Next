import type { Course } from '@semestra/api-client'
import { academicsCourseGetOptions } from '@semestra/api-client/react-query'
import { type QueryClient, useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { useEffect, useEffectEvent, useRef } from 'react'
import { useHostAction } from '@/app/commands/bus'
import type { PageContribution, Scope } from '@/app/extensions'
import { isApple, useHotkey } from '@/app/hotkeys'
import { usePreferences } from '@/app/preferences'
import { useModules } from '@/app/registry'
import { m } from '@/paraglide/messages'
import { coursePath } from '../paths'
import { coursePage } from './course-tab'

const THROTTLE_MS = 150

/** What a page's `availabilityQuery` has cached for `scope`; not loaded yet counts as unavailable. */
function availabilityData(queryClient: QueryClient, page: PageContribution, scope: Scope) {
  const query = page.availabilityQuery?.(scope)
  return query ? queryClient.getQueryData(query.queryKey) : undefined
}

/**
 * `Cmd/Ctrl + ↑/↓` on a course page opens the previous/next course of the same term, on the
 * current tab while the "keep the course tab" preference is on and the target course has that
 * tab, otherwise on its overview (M02 §5.1). A held
 * key switches at most every 150 ms. Pressing Cmd/Ctrl preloads the routes of the previous and
 * next course (code, board and data, as hovering their links does), and each switch preloads the
 * new neighbours while the key is still held, so the course that opens is ready.
 */
export function useCourseSwitchHotkey({
  programId,
  courseId,
  termId,
  pageId,
  courses,
}: {
  programId: string
  courseId: string
  termId: string | undefined
  pageId: string
  courses: readonly Course[]
}) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const modules = useModules()
  const last = useRef(0)
  const keep = usePreferences().data?.keep_course_tab ?? true

  // Fetch the neighbours ahead of time so the switch shows data at once.
  const index = courses.findIndex((c) => c.id === courseId)
  const prevId = index > 0 ? courses[index - 1]?.id : undefined
  const nextId = index >= 0 ? courses[index + 1]?.id : undefined
  useEffect(() => {
    for (const id of [prevId, nextId]) {
      if (id) void queryClient.prefetchQuery(academicsCourseGetOptions({ path: { course_id: id } }))
    }
  }, [queryClient, prevId, nextId])

  /** The tab switching to `target` opens; none is its overview. */
  const pageOf = (target: Course) => {
    const scope: Scope = { kind: 'course', programId, courseId: target.id }
    const tab = keep && pageId !== 'overview' ? pageId : undefined
    const contribution = tab
      ? coursePage(
          modules.flatMap((module) => module.pages ?? []),
          tab,
        )
      : undefined
    return contribution &&
      (contribution.isAvailable?.(scope, availabilityData(queryClient, contribution, scope)) ??
        true)
      ? tab
      : undefined
  }

  /** Preloads switching to these courses, like a hovered link. */
  const preloadSwitch = (...targets: (Course | undefined)[]) => {
    for (const course of targets) {
      if (!course) continue
      const params = { programId, courseId: course.id }
      const search: { fromTerm?: string } = termId ? { fromTerm: termId } : {}
      const page = pageOf(course)
      const preloading = page
        ? router.preloadRoute({
            to: '/p/$programId/c/$courseId/$page',
            params: { ...params, page },
            search,
          })
        : router.preloadRoute({ to: '/p/$programId/c/$courseId', params, search })
      preloading.catch(() => undefined)
    }
  }

  const onModifier = useEffectEvent((event: KeyboardEvent) => {
    // The key `mod` stands for: ⌘ on Apple keyboards, Ctrl elsewhere.
    if (event.repeat || index < 0 || event.key !== (isApple() ? 'Meta' : 'Control')) return
    preloadSwitch(courses[index - 1], courses[index + 1])
  })
  useEffect(() => {
    window.addEventListener('keydown', onModifier)
    return () => window.removeEventListener('keydown', onModifier)
  }, [])

  const switchCourse = (step: 1 | -1) => {
    const target = courses[index + step]
    if (!target) return
    void queryClient.prefetchQuery(academicsCourseGetOptions({ path: { course_id: target.id } }))
    router.history.push(coursePath(programId, target.id, pageOf(target), termId))
    // The key is still held: the course after it the same way is likely next. Only that one:
    // the course on the other side is the one just left, whose code, board and data are
    // already here, so preloading it would only run its loader again.
    preloadSwitch(courses[index + 2 * step])
  }
  useHostAction('course.previous', () => switchCourse(-1), prevId !== undefined)
  useHostAction('course.next', () => switchCourse(1), nextId !== undefined)

  useHotkey(
    'mod+up, mod+down',
    (event) => {
      const now = performance.now()
      if (now - last.current < THROTTLE_MS) return
      last.current = now
      switchCourse(event.key === 'ArrowDown' ? 1 : -1)
    },
    {
      description: m.hotkeys_switch_course,
      order: 50,
      // Not a course of the list: the arrows keep their usual meaning.
      ignoreEventWhen: () => index < 0,
    },
  )
}
