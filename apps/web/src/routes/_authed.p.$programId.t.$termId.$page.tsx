import { createFileRoute } from '@tanstack/react-router'
import { loadRegistry } from '@/app/load-registry'
import { pageSearch } from '@/lib/page-search'
import { TermView } from '@/modules/academics/scope-views'

/** String search params belong to the page itself (e.g. the open announcement, M09). */
export const Route = createFileRoute('/_authed/p/$programId/t/$termId/$page')({
  validateSearch: pageSearch,
  // The page's data, on every navigation and hover (`prefetchPage`), not on a change of the
  // page's own search params.
  beforeLoad: ({ context, params, preload, cause }) => {
    if (cause === 'stay') return
    loadRegistry()
      .then(({ prefetchPage }) =>
        prefetchPage(
          { kind: 'term', programId: params.programId, termId: params.termId },
          params.page,
          context.queryClient,
          { preload },
        ),
      )
      .catch(() => undefined) // the loader reports it
  },
  loader: async ({ context, params }) =>
    (await loadRegistry()).preloadPage(
      { kind: 'term', programId: params.programId, termId: params.termId },
      params.page,
      context.queryClient,
    ),
  component: TermPage,
})

function TermPage() {
  const { programId, termId, page } = Route.useParams()
  return <TermView key={`${termId}:${page}`} programId={programId} termId={termId} pageId={page} />
}
