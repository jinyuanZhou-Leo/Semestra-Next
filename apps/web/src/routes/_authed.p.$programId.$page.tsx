import { createFileRoute } from '@tanstack/react-router'
import { loadRegistry } from '@/app/load-registry'
import { ProgramView } from '@/modules/academics/scope-views'

/** A Program-scope page contributed by any module, e.g. `/p/<id>/today` (M04). */
export const Route = createFileRoute('/_authed/p/$programId/$page')({
  loader: async ({ context, params, preload, location }) =>
    (await loadRegistry()).preloadPage(
      { kind: 'program', programId: params.programId },
      params.page,
      context.queryClient,
      // A link to a task (`?task=`, M05) loads its details with the page.
      { preload, search: location.search },
    ),
  component: ProgramPage,
})

function ProgramPage() {
  const { programId, page } = Route.useParams()
  return <ProgramView key={page} programId={programId} pageId={page} />
}
