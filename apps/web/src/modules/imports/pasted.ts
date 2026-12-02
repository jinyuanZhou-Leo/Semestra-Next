import {
  type ImportSession,
  type ImportSessionDetail,
  importsSessionCreate,
  type PastedInto,
} from '@semestra/api-client'
import type { QueryClient } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import { invalidateOperations } from '@/app/api'
import { storeSession } from './queries'

/**
 * Where text pasted into a new to-do was pasted (M05 §5.1): set only by the to-do list when it
 * starts the import, so no other import of text (the assistant's, the dialog's) is taken for one.
 */
function pastedInto(session: Pick<ImportSession, 'source_meta'>): PastedInto | undefined {
  const pasted = session.source_meta.pasted
  return pasted && typeof pasted === 'object' ? (pasted as PastedInto) : undefined
}

/**
 * Text pasted into a new to-do, read and reviewed where it was pasted, in the to-do list, not in
 * the import dialog.
 */
export function isPastedText(session: Pick<ImportSession, 'source_meta'>) {
  return pastedInto(session) !== undefined
}

/**
 * Where a new to-do was being added: its course, else the term (the current one when absent),
 * and the list it was in, which the to-dos read from the text are added to.
 */
export type PastedTarget = {
  courseId: string | null
  termId?: string
  listId?: string
  /** The to-do page it was pasted on, which its way back (the status line) opens. */
  page?: PastedPage
}

/** A to-do page: a Program's, a term's or a course's. */
export type PastedPage = { scope: 'program' | 'term' | 'course'; id: string }

/**
 * A text being sent, until its import exists: shown in its place right away, so the new to-do
 * turns into the reading without a gap. `origin` is the board card it was pasted in.
 */
export type StartingPaste = { key: number; target: PastedTarget; text: string; origin?: string }

let starting: readonly StartingPaste[] = []
let nextKey = 1
const listeners = new Set<() => void>()
function emit() {
  for (const listener of listeners) listener()
}

export function useStartingPastes(): readonly StartingPaste[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => starting,
  )
}

/** The board card an import of pasted text was started in (kept with the import). */
export function pastedCard(session: Pick<ImportSession, 'source_meta'>): string | undefined {
  return pastedInto(session)?.card_id ?? undefined
}

/**
 * Starts reading pasted text for its dates (the click is the user's choice to read it): the import
 * exists, and is in the list of unfinished ones, once this resolves. A board card it was pasted
 * in (`origin`) is kept with the import, so it is reviewed in that card wherever it is opened.
 */
export async function startPastedImport(
  queryClient: QueryClient,
  programId: string,
  target: PastedTarget,
  text: string,
  origin?: string,
): Promise<ImportSessionDetail> {
  const entry = { key: nextKey++, target, text, origin }
  starting = [...starting, entry]
  emit()
  try {
    const { data } = await importsSessionCreate({
      path: { program_id: programId },
      body: {
        source_kind: 'text',
        target: target.courseId
          ? { kind: 'course', course_id: target.courseId }
          : { kind: 'term', term_id: target.termId ?? null },
        text,
        source_meta: {
          only: 'dates',
          pasted: {
            ...(origin ? { card_id: origin } : {}),
            ...(target.listId ? { list_id: target.listId } : {}),
            ...(target.page ? { page: target.page } : {}),
          },
        },
      },
      throwOnError: true,
    })
    storeSession(queryClient, data)
    await invalidateOperations(queryClient, ['importsSessionList'])
    return data
  } finally {
    starting = starting.filter((each) => each !== entry)
    emit()
  }
}

/**
 * The to-do page a pasted text waits on: the one it was pasted on, else its course's, else its
 * term's.
 */
export function pastedPage(
  session: Pick<ImportSession, 'program_id' | 'target' | 'id' | 'source_meta'>,
) {
  const { program_id: programId, target } = session
  const hash = pastedAnchor(session.id)
  const page = pastedInto(session)?.page ?? undefined
  if (page?.scope === 'program') {
    return { to: '/p/$programId/$page' as const, params: { programId, page: 'tasks' }, hash }
  }
  const courseId = page ? (page.scope === 'course' ? page.id : null) : target.course_id
  if (courseId) {
    return {
      to: '/p/$programId/c/$courseId/$page' as const,
      params: { programId, courseId, page: 'tasks' },
      hash,
    }
  }
  return {
    to: '/p/$programId/t/$termId/$page' as const,
    params: { programId, termId: page?.id ?? target.term_id ?? '', page: 'tasks' },
    hash,
  }
}

/** The element id of a pasted text's block in the list, which its link scrolls to. */
export function pastedAnchor(sessionId: string): string {
  return `pasted-${sessionId}`
}

/** A to-do page's scope: a term's page shows its courses' pasted texts too, in every list. */
export type PastedScope = { termId?: string; courseId?: string }

export function pastedInScope(session: Pick<ImportSession, 'target'>, scope: PastedScope): boolean {
  if (scope.courseId) return session.target.course_id === scope.courseId
  if (scope.termId) return session.target.term_id === scope.termId
  return true
}

export function startingInScope({ target }: StartingPaste, scope: PastedScope): boolean {
  if (scope.courseId) return target.courseId === scope.courseId
  if (scope.termId) return target.termId === scope.termId
  return true
}
