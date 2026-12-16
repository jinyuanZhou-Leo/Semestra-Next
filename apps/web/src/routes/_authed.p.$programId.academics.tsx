import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router'
import { preloadable } from '@/app/extensions'
import { loadRegistry } from '@/app/load-registry'
import { ALL_COURSES } from '@/modules/academics/paths'
import { prefetchTermsAndCourses } from '@/modules/academics/queries'

// Loaded by the loader on a computer only: a phone shows the courses tab here (M17 `mobileTabs`).
const TermsAndCoursesPage = preloadable(
  () => import('@/modules/academics/pages/TermsAndCoursesPage'),
)

type Search = { term?: string }

/**
 * `?term=<id>` shows that term, `?term=all` every course, none the current term. Addresses from
 * before the page lost its tabs still work: `?tab=courses` was all courses, and with a `term`
 * that term's courses, which is now that term.
 */
export const Route = createFileRoute('/_authed/p/$programId/academics')({
  validateSearch: (search: Record<string, unknown>): Search => {
    if (typeof search.term === 'string' && search.term) return { term: search.term }
    return search.tab === 'courses' ? { term: ALL_COURSES } : {}
  },
  // …and the address loses the `tab` it no longer means anything by.
  beforeLoad: ({ context, location, params, search, preload, cause }) => {
    if ('tab' in location.search) {
      const { term } = search
      throw redirect({
        to: '/p/$programId/academics',
        params,
        search: term ? { term } : {},
        replace: true,
      })
    }
    // The page's data (see `prefetchPage`), not when only `?term=` changes.
    if (cause === 'stay') return
    loadRegistry()
      .then(({ prefetchProgramRoute }) =>
        prefetchProgramRoute(params.programId, 'academics', context.queryClient, {
          preload,
          prefetch: prefetchTermsAndCourses,
        }),
      )
      .catch(() => undefined) // the loader reports it
  },
  loader: async ({ context, params }) =>
    (await loadRegistry()).preloadProgramRoute(
      params.programId,
      'academics',
      TermsAndCoursesPage,
      context.queryClient,
    ),
  component: TermsAndCourses,
})

function TermsAndCourses() {
  const { programId } = Route.useParams()
  const { term } = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  const select = (next: string) => void navigate({ search: { term: next }, replace: true })
  return <TermsAndCoursesPage programId={programId} selected={term} onSelect={select} />
}
