import { createFileRoute } from '@tanstack/react-router'
import { loadRegistry } from '@/app/load-registry'
import { ProgramView } from '@/modules/academics/scope-views'

/** A Program-scope page contributed by any module, e.g. `/p/<id>/today` (M04). */
export const Route = createFileRoute('/_authed/p/$programId/$page')({
  // The page's data, on every navigation and hover (`prefetchPage`), not on a change of the
  // page's own search params.
  beforeLoad: ({ context, params, preload, cause, location }) => {
    if (cause === 'stay') return
    loadRegistry()
      .then(({ prefetchPage }) =>
        prefetchPage(
          { kind: 'program', programId: params.programId },
          params.page,
          context.queryClient,
          // A link to a task (`?task=`, M05) loads its details with the page.
          { preload, search: location.search },
        ),
      )
      .catch(() => undefined) // the loader reports it
  },
  loader: async ({ context, params }) =>
    (await loadRegistry()).preloadPage(
      { kind: 'program', programId: params.programId },
      params.page,
      context.queryClient,
    ),
  component: ProgramPage,
})

function ProgramPage() {
  const { programId, page } = Route.useParams()
  return <ProgramView key={page} programId={programId} pageId={page} />
}
