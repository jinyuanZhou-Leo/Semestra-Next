import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { toast } from 'sonner'
import { expect, onTestFinished, test } from 'vitest'
import { API, renderWithRouter, server } from '@/test-utils'
import { Toaster } from '@/ui/sonner'
import { course } from '@/modules/academics/test-data'
import { category, gradebook } from '../test-data'
import { CourseGradingSection } from './CourseGradingSection'

const book = gradebook({
  categories: [
    category({ id: 'k1', key: 'quiz', name: 'Quiz', position: 0 }),
    category({ id: 'k2', key: 'exam', name: 'Exam', position: 1 }),
  ],
})

test('categories reorder from the row menu and switch off with a plain "In use" toggle', async () => {
  const orders: unknown[] = []
  const patches: unknown[] = []
  server.use(
    http.get(`${API}/courses/c1/gradebook`, () => HttpResponse.json(book)),
    http.put(`${API}/courses/c1/grading-category-order`, async ({ request }) => {
      orders.push(await request.json())
      return HttpResponse.json({ ok: true })
    }),
    http.patch(`${API}/grading-categories/:id`, async ({ request }) => {
      patches.push(await request.json())
      return HttpResponse.json(book.categories[0])
    }),
  )
  const user = userEvent.setup()
  renderWithRouter(
    <CourseGradingSection scope={{ kind: 'course', programId: 'p1', courseId: 'c1' }} />,
  )

  const table = await screen.findByRole('table', { name: 'Categories' })
  expect(within(table).getByRole('button', { name: 'Drag Quiz to reorder' })).toBeInTheDocument()
  expect(
    screen.getByText(/can't be picked for new assessments/, { selector: 'p' }),
  ).toBeInTheDocument()

  await user.click(within(table).getByRole('button', { name: 'Actions for Quiz' }))
  expect(await screen.findByRole('menuitem', { name: 'Move up' })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
  await user.click(screen.getByRole('menuitem', { name: 'Move down' }))
  await waitFor(() => expect(orders).toEqual([{ category_ids: ['k2', 'k1'] }]))

  await user.click(within(table).getByRole('switch', { name: 'In use: Exam' }))
  await waitFor(() => expect(patches).toEqual([{ archived: true }]))
})

test('a failed reorder puts the rows back without an unhandled rejection', async () => {
  let attempts = 0
  server.use(
    http.get(`${API}/courses/c1/gradebook`, () => HttpResponse.json(book)),
    http.put(`${API}/courses/c1/grading-category-order`, () => {
      attempts += 1
      return HttpResponse.json(
        { error: { code: 'common.internal', params: {}, request_id: 'r1' } },
        { status: 500 },
      )
    }),
  )
  const user = userEvent.setup()
  renderWithRouter(
    <CourseGradingSection scope={{ kind: 'course', programId: 'p1', courseId: 'c1' }} />,
  )
  const table = await screen.findByRole('table', { name: 'Categories' })
  await user.click(within(table).getByRole('button', { name: 'Actions for Quiz' }))
  await user.click(await screen.findByRole('menuitem', { name: 'Move down' }))
  await waitFor(() => expect(attempts).toBe(1))
  await waitFor(() => {
    const names = within(table)
      .getAllByRole('textbox', { name: 'Category name' })
      .map((input) => (input as HTMLInputElement).value)
    expect(names).toEqual(['Quiz', 'Exam'])
  })
})

test('"In GPA" flips as it is clicked, and back with a toast when the server refuses', async () => {
  onTestFinished(() => void toast.dismiss())
  const noAnswer = () => {}
  let answer: (response: Response) => void = noAnswer
  server.use(
    http.get(`${API}/courses/c1/gradebook`, () =>
      HttpResponse.json({ ...book, include_in_gpa: true }),
    ),
    http.patch(`${API}/courses/c1`, () => new Promise<Response>((resolve) => (answer = resolve))),
  )
  const user = userEvent.setup()
  renderWithRouter(
    <>
      <CourseGradingSection scope={{ kind: 'course', programId: 'p1', courseId: 'c1' }} />
      <Toaster />
    </>,
  )
  const gpa = await screen.findByRole('switch', { name: 'In GPA' })
  expect(gpa).toBeChecked()
  await user.click(gpa)
  // Before the server answers (the change waits only for in-flight reads to be cancelled).
  await waitFor(() => expect(gpa).not.toBeChecked())
  await waitFor(() => expect(answer).not.toBe(noAnswer))
  answer(
    HttpResponse.json(
      { error: { code: 'common.internal', params: {}, request_id: 'r1' } },
      { status: 500 },
    ),
  )
  await waitFor(() => expect(gpa).toBeChecked())
  expect(await screen.findByText('Something went wrong. Try again.')).toBeInTheDocument()
})

test('two quick clicks of "In GPA" reach the server in order and end on the last one', async () => {
  // The first answer is held back. Sent together, the second would be applied first and the
  // first last; sent in order, the server and the switch end on what was clicked last.
  let stored = true
  const received: boolean[] = []
  let releaseFirst: () => void = () => {}
  server.use(
    http.get(`${API}/courses/c1/gradebook`, () =>
      HttpResponse.json({ ...book, include_in_gpa: stored }),
    ),
    http.patch(`${API}/courses/c1`, async ({ request }) => {
      const { include_in_gpa } = (await request.json()) as { include_in_gpa: boolean }
      received.push(include_in_gpa)
      if (received.length === 1) await new Promise<void>((resolve) => (releaseFirst = resolve))
      stored = include_in_gpa
      return HttpResponse.json(course({ id: 'c1', term_ids: [], include_in_gpa }))
    }),
  )
  const user = userEvent.setup()
  renderWithRouter(
    <CourseGradingSection scope={{ kind: 'course', programId: 'p1', courseId: 'c1' }} />,
  )
  const gpa = await screen.findByRole('switch', { name: 'In GPA' })
  await user.click(gpa)
  await waitFor(() => expect(gpa).not.toBeChecked())
  await user.click(gpa)
  await waitFor(() => expect(gpa).toBeChecked())
  await waitFor(() => expect(received).toEqual([false]))
  releaseFirst()
  await waitFor(() => expect(received).toEqual([false, true]))
  await waitFor(() => expect(stored).toBe(true))
  // The first answer and the reads after it never show the first click again.
  expect(gpa).toBeChecked()
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(gpa).toBeChecked()
})
