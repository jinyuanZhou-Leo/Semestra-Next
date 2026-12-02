import { expect, test } from 'vitest'
import { pastedPage } from './pasted'

const session = (source_meta: Record<string, unknown>) => ({
  id: 's1',
  program_id: 'p1',
  target: { kind: 'course' as const, course_id: 'c1', term_id: 't1' },
  source_meta,
})

test('a pasted text is reviewed back on the page it was pasted on', () => {
  // Pasted in the Program's list with a course picked: back to the Program's list.
  expect(pastedPage(session({ pasted: { page: { scope: 'program', id: 'p1' } } }))).toMatchObject({
    to: '/p/$programId/$page',
    params: { programId: 'p1', page: 'tasks' },
    hash: 'pasted-s1',
  })
  expect(pastedPage(session({ pasted: { page: { scope: 'term', id: 't1' } } }))).toMatchObject({
    to: '/p/$programId/t/$termId/$page',
    params: { termId: 't1' },
  })
  // A card's (no page): its course's list.
  expect(pastedPage(session({ pasted: {} }))).toMatchObject({
    to: '/p/$programId/c/$courseId/$page',
    params: { courseId: 'c1' },
  })
})
