import { createFileRoute } from '@tanstack/react-router'
import { loadRegistry } from '@/app/load-registry'
import { pageSearch } from '@/lib/page-search'
import { CourseView } from '@/modules/academics/scope-views'

/** Other string search params belong to the page itself (e.g. the Canvas tab's location, M16). */
export const Route = createFileRoute('/_authed/p/$programId/c/$courseId/$page')({
  validateSearch: pageSearch,
  // The page's data, on every navigation and hover (`prefetchPage`), not on a change of the
  // page's own search params.
  beforeLoad: ({ context, params, preload, cause, location }) => {
    if (cause === 'stay') return
    loadRegistry()
      .then(({ prefetchPage }) =>
        prefetchPage(
          { kind: 'course', programId: params.programId, courseId: params.courseId },
          params.page,
          context.queryClient,
          // The Canvas tab opens where the link points (`?tab=&ref=`, M16).
          { preload, search: location.search },
        ),
      )
      .catch(() => undefined) // the loader reports it
  },
  loader: async ({ context, params }) =>
    (await loadRegistry()).preloadPage(
      { kind: 'course', programId: params.programId, courseId: params.courseId },
      params.page,
      context.queryClient,
    ),
  component: CoursePage,
})

function CoursePage() {
  const { programId, courseId, page } = Route.useParams()
  const { fromTerm } = Route.useSearch()
  return (
    <CourseView
      key={`${courseId}:${page}`}
      programId={programId}
      courseId={courseId}
      pageId={page}
      fromTerm={fromTerm}
    />
  )
}
