import type { ImportSession, PastedInto } from '@semestra/api-client'

/** Where text pasted into a new to-do was pasted (M05 §5.1), kept with its import. */
function pastedInto(session: Pick<ImportSession, 'source_meta'>): PastedInto | undefined {
  const pasted = session.source_meta.pasted
  return pasted && typeof pasted === 'object' ? (pasted as PastedInto) : undefined
}

/**
 * Text pasted into a new to-do (an import of its own kind, `paste`, that only the to-do list
 * starts): read and reviewed where it was pasted, in the to-do list, not in the import dialog.
 */
export function isPastedText(session: Pick<ImportSession, 'source_kind'>) {
  return session.source_kind === 'paste'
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

/** The board card an import of pasted text was started in (kept with the import). */
export function pastedCard(session: Pick<ImportSession, 'source_meta'>): string | undefined {
  return pastedInto(session)?.card_id ?? undefined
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
