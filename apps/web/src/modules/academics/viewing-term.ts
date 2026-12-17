import type { Course, Program, Term } from '@semestra/api-client'
import type { QueryClient } from '@tanstack/react-query'
import {
  academicsCourseGetOptions,
  academicsProgramGetOptions,
  academicsTermListOptions,
} from '@semestra/api-client/react-query'
import { useQuery } from '@tanstack/react-query'
import { useLocation } from '@tanstack/react-router'
import { useEffect } from 'react'
import type { PageContribution, Scope } from '@/app/extensions'
import { localQueryData } from '@/app/kept-queries'
import { localUiPref, readUiPref, useUiPref } from '@/app/ui-pref'
import { todayIn } from '@/modules/schedule/time'
import { CURRENT_TERM_KEY, termInEffect, useCurrentTerm } from './current-term'
import { courseListOptions, courseTermId, useTerms } from './queries'

/**
 * UI state `academics.viewing_term.<programId>`: the term the sidebar shows when it is not the
 * current one (M02 §5.1), null for the current term. Opening another term's page sets it; it stays
 * until the user goes back to the current term, so other pages keep that term in the sidebar.
 */
const VIEWING_TERM_KEY = 'academics.viewing_term'

const TERM_IN_PATH = /^\/p\/[^/]+\/t\/([^/?#]+)/
const COURSE_IN_PATH = /^\/p\/[^/]+\/c\/([^/?#]+)/

/**
 * The term of the page on screen: a term page's, or the term a course page belongs to (the one
 * its breadcrumb shows, M02 §5.5); undefined elsewhere and while the course loads.
 */
function usePageTerm(pathname: string, terms: readonly Term[] | undefined): string | undefined {
  const inPath = TERM_IN_PATH.exec(pathname)?.[1]
  const courseId = inPath ? undefined : COURSE_IN_PATH.exec(pathname)?.[1]
  const fromTerm = useLocation({
    select: (l) => (l.search as { fromTerm?: unknown }).fromTerm,
  })
  const course = useQuery({
    ...academicsCourseGetOptions({ path: { course_id: courseId ?? '' } }),
    enabled: courseId !== undefined,
  }).data
  if (inPath) return inPath
  if (!courseId || !course) return undefined
  return courseTermId(course, terms, typeof fromTerm === 'string' ? fromTerm : undefined)
}

/** The term the sidebar shows: the one asked for (the page's, else the remembered), else the current. */
function pickViewedTerm(
  terms: readonly Term[] | undefined,
  askedId: string | null | undefined,
  current: Term | undefined,
): Term | undefined {
  return terms?.find((t) => t.id === askedId) ?? current
}

/**
 * The term the sidebar shows: the term of the page on screen, else the one the user went to last
 * (until they go back), else the current term. `isOther` tells whether it is not the current one.
 */
export function useViewedTerm(programId: string, pathname: string) {
  const { term: current } = useCurrentTerm(programId)
  const terms = useTerms(programId).data?.items
  const [viewingId, setViewingId] = useUiPref<string | null>(VIEWING_TERM_KEY, null, {
    scope: programId,
  })
  const pageTerm = usePageTerm(pathname, terms)
  const term = pickViewedTerm(terms, pageTerm ?? viewingId, current)
  return {
    term,
    current,
    terms: terms ?? [],
    loaded: terms !== undefined,
    isOther: term !== undefined && current !== undefined && term.id !== current.id,
    backToCurrent: () => setViewingId(null),
  }
}

/**
 * A term or course page remembers its term as the one the sidebar shows (or forgets it for the
 * current term). A course page passes undefined until it knows its term.
 */
export function useRememberViewedTerm(programId: string, termId: string | undefined) {
  const { term: current } = useCurrentTerm(programId)
  const [viewingId, setViewingId] = useUiPref<string | null>(VIEWING_TERM_KEY, null, {
    scope: programId,
  })
  const next =
    current === undefined || termId === undefined
      ? undefined
      : termId === current.id
        ? null
        : termId
  useEffect(() => {
    if (next !== undefined && next !== viewingId) setViewingId(next)
  }, [next, viewingId, setViewingId])
}

/**
 * The term the sidebar shows, outside React (the start page, M11 `start_page`; the Program route's
 * loader with the address it opens): the same choice as `useViewedTerm`. A course's address asks
 * for the course's term (`fromTerm` is the address's search value), which needs the course read.
 */
export async function viewedTerm(
  queryClient: QueryClient,
  programId: string,
  pathname = '',
  fromTerm?: string,
): Promise<Term | undefined> {
  const courseId = COURSE_IN_PATH.exec(pathname)?.[1]
  const [terms, program, viewingId, chosenId, course] = await Promise.all([
    queryClient.ensureQueryData(academicsTermListOptions({ path: { program_id: programId } })),
    queryClient.ensureQueryData(academicsProgramGetOptions({ path: { program_id: programId } })),
    // Kept values will do: `termOf` takes them only for terms in the list.
    readUiPref<string | null>(queryClient, `${VIEWING_TERM_KEY}.${programId}`, {
      displayOnly: true,
    }),
    readUiPref<string | null>(queryClient, `${CURRENT_TERM_KEY}.${programId}`, {
      displayOnly: true,
    }),
    courseId
      ? queryClient
          .ensureQueryData(academicsCourseGetOptions({ path: { course_id: courseId } }))
          .catch(() => undefined)
      : undefined,
  ])
  return termOf(terms.items, program, { pathname, fromTerm, viewingId, chosenId, course })
}

/**
 * `viewedTerm` from what this browser already has (the cache, and what it kept from the last
 * visit), never waiting for the server; undefined when anything it needs is missing.
 */
async function localViewedTerm(
  queryClient: QueryClient,
  programId: string,
  pathname: string,
  fromTerm: string | undefined,
): Promise<Term | undefined> {
  const courseId = COURSE_IN_PATH.exec(pathname)?.[1]
  const path = { program_id: programId }
  const [terms, program, viewing, chosen, course] = await Promise.all([
    localQueryData(queryClient, academicsTermListOptions({ path })),
    localQueryData(queryClient, academicsProgramGetOptions({ path })),
    localUiPref<string | null>(queryClient, `${VIEWING_TERM_KEY}.${programId}`),
    localUiPref<string | null>(queryClient, `${CURRENT_TERM_KEY}.${programId}`),
    courseId
      ? localQueryData(queryClient, academicsCourseGetOptions({ path: { course_id: courseId } }))
      : undefined,
  ])
  if (!terms || !program || !viewing || !chosen || (courseId && !course)) return undefined
  return termOf(terms.items, program, {
    pathname,
    fromTerm,
    viewingId: viewing.value,
    chosenId: chosen.value,
    course,
  })
}

function termOf(
  terms: readonly Term[],
  program: Program,
  {
    pathname,
    fromTerm,
    viewingId,
    chosenId,
    course,
  }: {
    pathname: string
    fromTerm: string | undefined
    viewingId: string | null | undefined
    chosenId: string | null | undefined
    course: Course | undefined
  },
): Term | undefined {
  const pageTermId =
    TERM_IN_PATH.exec(pathname)?.[1] ?? (course && courseTermId(course, terms, fromTerm))
  return pickViewedTerm(
    terms,
    pageTermId ?? viewingId,
    termInEffect(terms, chosenId, todayIn(program.timezone)),
  )
}

/** A read `prefetchSidebarTerm` starts: a course list, or a page's `availabilityQuery`. */
type Read = NonNullable<ReturnType<NonNullable<PageContribution['availabilityQuery']>>>

/**
 * Starts what the sidebar lists for the term it shows (`viewedTerm`) from the Program's route
 * loader, instead of after the shell has rendered: the term's courses, and `pages(scope)`, the
 * reads that decide which of the term's pages show; on a course's address also `pages` of the
 * course, which decide its tabs. Resolves once what this browser kept of it from the last visit
 * is in the cache, never waiting for the server (`localQueryData`): the loader waits for that
 * much, so the shell opened again shows its sidebar and tabs whole, not in steps.
 */
export async function prefetchSidebarTerm(
  queryClient: QueryClient,
  programId: string,
  {
    pathname,
    fromTerm,
    pages = () => Promise.resolve([]),
  }: {
    pathname: string
    fromTerm?: string
    pages?: (scope: Scope) => Promise<readonly Read[]>
  },
): Promise<void> {
  const reads = async (term: Term): Promise<readonly Read[]> => [
    courseListOptions(programId, term.id),
    ...(await pages({ kind: 'term', programId, termId: term.id })),
  ]
  void viewedTerm(queryClient, programId, pathname, fromTerm)
    .then(async (term) => {
      for (const read of term ? await reads(term) : [])
        queryClient.ensureQueryData(read).catch(() => undefined)
    })
    .catch(() => undefined)
  const courseId = COURSE_IN_PATH.exec(pathname)?.[1]
  const course = courseId
    ? pages({ kind: 'course', programId, courseId }).then((tabs) =>
        Promise.all(tabs.map((read) => localQueryData(queryClient, read))),
      )
    : undefined
  const kept = await localViewedTerm(queryClient, programId, pathname, fromTerm)
  await Promise.all([
    course,
    kept && Promise.all((await reads(kept)).map((read) => localQueryData(queryClient, read))),
  ])
}
