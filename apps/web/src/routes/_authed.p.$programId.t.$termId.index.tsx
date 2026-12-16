import { createFileRoute } from '@tanstack/react-router'
import { OVERVIEW_PAGE } from '@/app/host/nav-options'
import { loadRegistry } from '@/app/load-registry'
import { TermView } from '@/modules/academics/scope-views'

export const Route = createFileRoute('/_authed/p/$programId/t/$termId/')({
  // The page's data, on every navigation and hover (`prefetchPage`), not on a change of the
  // page's own search params.
  beforeLoad: ({ context, params, preload, cause }) => {
    if (cause === 'stay') return
    loadRegistry()
      .then(({ prefetchPage }) =>
        prefetchPage(
          { kind: 'term', programId: params.programId, termId: params.termId },
          OVERVIEW_PAGE,
          context.queryClient,
          { preload },
        ),
      )
      .catch(() => undefined) // the loader reports it
  },
  loader: async ({ context, params }) =>
    (await loadRegistry()).preloadPage(
      { kind: 'term', programId: params.programId, termId: params.termId },
      OVERVIEW_PAGE,
      context.queryClient,
    ),
  component: TermOverview,
})

function TermOverview() {
  const { programId, termId } = Route.useParams()
  return <TermView key={termId} programId={programId} termId={termId} />
}
