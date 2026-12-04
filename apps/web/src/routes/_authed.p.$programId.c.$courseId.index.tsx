import { createFileRoute } from '@tanstack/react-router'
import { OVERVIEW_PAGE } from '@/app/host/nav-options'
import { loadRegistry } from '@/app/load-registry'
import { CourseView } from '@/modules/academics/shell/ScopeView'

export const Route = createFileRoute('/_authed/p/$programId/c/$courseId/')({
  loader: async ({ context, params, preload }) =>
    (await loadRegistry(context.queryClient)).preloadPage(
      { kind: 'course', programId: params.programId, courseId: params.courseId },
      OVERVIEW_PAGE,
      context.queryClient,
      { preload },
    ),
  component: CourseOverview,
})

function CourseOverview() {
  const { programId, courseId } = Route.useParams()
  const { fromTerm } = Route.useSearch()
  return <CourseView key={courseId} programId={programId} courseId={courseId} fromTerm={fromTerm} />
}
