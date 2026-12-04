import type { ProgramGrades } from '@semestra/api-client'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import type { CardProps } from '@/app/extensions'
import { API, renderWithRouter, server } from '@/test-utils'
import ProgramChartsCard from './cards/ProgramChartsCard'
import CourseSummaryCard from './cards/CourseSummaryCard'
import UpcomingCard from './cards/UpcomingCard'
import { academicsHandlers, defaultWorld } from '@/modules/academics/test-data'
import { gradebook, summary } from './test-data'

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

const cardProps = (scope: CardProps['scope'], size: CardProps['size']): CardProps => ({
  scope,
  size,
  instanceId: 'i1',
  settings: {},
})

function programGrades(hide: boolean): ProgramGrades {
  return {
    program_id: 'p1',
    max_points: 4,
    hide_grades: hide,
    gpa: 3.5,
    average_percentage: 82,
    credits_counted: 1,
    credits_earned: 1,
    credits_required: null,
    progress: null,
    graded_course_count: 2,
    term_count: 1,
    terms: [
      {
        term_id: 't1',
        name: 'Fall 2025',
        start_date: '2025-09-04',
        gpa: 3.5,
        cumulative_gpa: 3.5,
        credits_counted: 1,
        cumulative_credits: 1,
      },
    ],
  }
}

test('the Program chart shows only on hover while grades are hidden', async () => {
  server.use(
    http.get(`${API}/programs/p1/grade-summary`, () => HttpResponse.json(programGrades(true))),
  )
  renderWithRouter(<ProgramChartsCard {...cardProps({ kind: 'program', programId: 'p1' }, 'l')} />)
  const mask = (await screen.findAllByLabelText('Show grade'))[0]!
  // The chart keeps its place under the placeholder (so showing it moves nothing), out of sight
  // and hidden from assistive technology.
  expect(screen.queryByRole('figure', { name: 'GPA and cumulative GPA by term' })).toBeNull()
  await userEvent.hover(mask)
  const chart = await screen.findByRole('figure', { name: 'GPA and cumulative GPA by term' })
  expect(within(chart).getByText('Fall 2025: 3.50')).toBeInTheDocument()
  await userEvent.unhover(mask)
  expect(screen.queryByRole('figure', { name: 'GPA and cumulative GPA by term' })).toBeNull()
})

test('the Program chart is drawn straight away when GPA is not hidden', async () => {
  server.use(
    http.get(`${API}/programs/p1/grade-summary`, () => HttpResponse.json(programGrades(false))),
  )
  renderWithRouter(<ProgramChartsCard {...cardProps({ kind: 'program', programId: 'p1' }, 'l')} />)
  expect(
    await screen.findByRole('figure', { name: 'GPA and cumulative GPA by term' }),
  ).toBeInTheDocument()
})

test('a final grade entered without any assessments shows on the card', async () => {
  const book = gradebook({
    result: { ...gradebook().result, final_override_percentage: 91 },
    summary: summary({
      weights_ok: false,
      weight_total: 0,
      current_percentage: null,
      current_points: null,
      current_letter: null,
      final_percentage: 91,
      final_points: 4,
      final_letter: 'A+',
      final_source: 'override',
      overridden: true,
    }),
    assessments: [],
  })
  server.use(http.get(`${API}/courses/c1/gradebook`, () => HttpResponse.json(book)))
  renderWithRouter(
    <CourseSummaryCard {...cardProps({ kind: 'course', programId: 'p1', courseId: 'c1' }, 'm')} />,
  )
  expect(await screen.findByText('91%')).toBeInTheDocument()
})

test('the upcoming card on a term board asks only for that term, not for a course', async () => {
  // A course read with no course would 404, and a missing course sends the page elsewhere.
  server.use(
    http.get(`${API}/programs/p1/upcoming-assessments`, () =>
      HttpResponse.json({
        items: [
          { id: 'a1', course_id: 'c1', title: 'Midterm', due_date: '2099-01-10', due_time: null },
        ],
      }),
    ),
    ...academicsHandlers(defaultWorld()),
  )
  renderWithRouter(
    <UpcomingCard {...cardProps({ kind: 'term', programId: 'p1', termId: 't2' }, 'm')} />,
  )
  expect(await screen.findByText('Midterm')).toBeInTheDocument()
})
