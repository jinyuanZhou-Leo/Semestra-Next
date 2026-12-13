import { scopePath } from '@/app/extensions'

export const programPath = (programId: string) => scopePath({ kind: 'program', programId })

export const termPath = (programId: string, termId: string, pageId?: string) =>
  scopePath({ kind: 'term', programId, termId }, pageId)

/** A course page; `fromTerm` tells the breadcrumb which term the user came from. */
export function coursePath(
  programId: string,
  courseId: string,
  pageId?: string,
  fromTerm?: string,
) {
  const base = scopePath({ kind: 'course', programId, courseId }, pageId)
  return fromTerm ? `${base}?fromTerm=${encodeURIComponent(fromTerm)}` : base
}

/** `?term=` of the "Terms & courses" page for every course rather than one term. */
export const ALL_COURSES = 'all'

/** The "Terms & courses" page showing a term (`ALL_COURSES`: every course; none: the current term). */
export function termsAndCoursesPath(programId: string, opts: { term?: string } = {}) {
  const base = `/p/${programId}/academics`
  return opts.term ? `${base}?term=${encodeURIComponent(opts.term)}` : base
}

export const newTermPath = (programId: string) => `/p/${programId}/terms/new`
