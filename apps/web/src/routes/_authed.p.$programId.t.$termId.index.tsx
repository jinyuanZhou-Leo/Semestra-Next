import { createFileRoute } from '@tanstack/react-router'
import { OVERVIEW_PAGE } from '@/app/host/nav-options'
import { loadRegistry } from '@/app/load-registry'
import { TermView } from '@/modules/academics/shell/ScopeView'

export const Route = createFileRoute('/_authed/p/$programId/t/$termId/')({
  loader: async ({ context, params, preload }) =>
    (await loadRegistry(context.queryClient)).preloadPage(
      { kind: 'term', programId: params.programId, termId: params.termId },
      OVERVIEW_PAGE,
      context.queryClient,
      { preload },
    ),
  component: TermOverview,
})

function TermOverview() {
  const { programId, termId } = Route.useParams()
  return <TermView key={termId} programId={programId} termId={termId} />
}
