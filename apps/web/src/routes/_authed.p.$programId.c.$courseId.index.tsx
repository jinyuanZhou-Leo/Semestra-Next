import { createFileRoute } from '@tanstack/react-router'
import { OVERVIEW_PAGE } from '@/app/host/nav-options'
import { loadRegistry } from '@/app/load-registry'
import { CourseView } from '@/modules/academics/scope-views'

export const Route = createFileRoute('/_authed/p/$programId/c/$courseId/')({
  // The page's data, on every navigation and hover (`prefetchPage`), not on a change of the
  // page's own search params.
  beforeLoad: ({ context, params, preload, cause }) => {
    if (cause === 'stay') return
    loadRegistry()
      .then(({ prefetchPage }) =>
        prefetchPage(
          { kind: 'course', programId: params.programId, courseId: params.courseId },
          OVERVIEW_PAGE,
          context.queryClient,
          { preload },
        ),
      )
      .catch(() => undefined) // the loader reports it
  },
  loader: async ({ context, params }) =>
    (await loadRegistry()).preloadPage(
      { kind: 'course', programId: params.programId, courseId: params.courseId },
      OVERVIEW_PAGE,
      context.queryClient,
    ),
  component: CourseOverview,
})

function CourseOverview() {
  const { programId, courseId } = Route.useParams()
  const { fromTerm } = Route.useSearch()
  return <CourseView key={courseId} programId={programId} courseId={courseId} fromTerm={fromTerm} />
}
