import { createFileRoute } from '@tanstack/react-router'
import { loadRegistry } from '@/app/load-registry'
import { pageSearch } from '@/lib/page-search'
import { TermView } from '@/modules/academics/scope-views'

/** String search params belong to the page itself (e.g. the open announcement, M09). */
export const Route = createFileRoute('/_authed/p/$programId/t/$termId/$page')({
  validateSearch: pageSearch,
  loader: async ({ context, params, preload, location }) =>
    (await loadRegistry()).preloadPage(
      { kind: 'term', programId: params.programId, termId: params.termId },
      params.page,
      context.queryClient,
      // A file opened by the address (`?file=`, M07) loads its preview with the page.
      { preload, search: location.search },
    ),
  component: TermPage,
})

function TermPage() {
  const { programId, termId, page } = Route.useParams()
  return <TermView key={`${termId}:${page}`} programId={programId} termId={termId} pageId={page} />
}
