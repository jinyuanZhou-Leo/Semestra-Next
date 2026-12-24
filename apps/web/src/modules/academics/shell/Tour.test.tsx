import { screen, waitFor } from '@testing-library/react'
import { Link } from '@tanstack/react-router'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, expect, test } from 'vitest'
import { API, renderWithRouter, server } from '@/test-utils'
import { TOUR_DONE_KEY, tourHref } from '../tour-done'
import { Tour } from './Tour'

let stored: Record<string, unknown>
beforeEach(() => {
  stored = { [TOUR_DONE_KEY]: false }
  server.use(
    http.post(`${API}/me/ui-state\\:get`, () => HttpResponse.json({ items: stored })),
    http.put(`${API}/me/ui-state/:key`, async ({ params, request }) => {
      stored[String(params.key)] = ((await request.json()) as { value: unknown }).value
      return HttpResponse.json({ key: params.key, value: stored[String(params.key)] })
    }),
    http.get(`${API}/ai/status`, () => HttpResponse.json({ items: [], usage_limit: null })),
  )
})

/** A page with the tour's targets, and "Show again" as Settings → About has it. */
function Page({ term }: { term: boolean }) {
  return (
    <>
      <nav data-tour="sidebar">{term ? <div data-tour="term" /> : null}</nav>
      <button type="button" data-tour="board-edit">
        Edit
      </button>
      <Link to={tourHref('p1')}>Show again</Link>
      <Tour />
    </>
  )
}

const press = async (name: string) => userEvent.click(await screen.findByRole('button', { name }))

test('goes forward and back, and starts over when seen again', async () => {
  const { router } = renderWithRouter(<Page term />, undefined, {
    path: '/p/$programId/today',
    at: '/p/p1/today',
  })
  expect(await screen.findByText('1 of 3')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Back' })).not.toBeInTheDocument()
  await press('Next')
  await press('Next')
  expect(await screen.findByText('3 of 3')).toBeInTheDocument()
  await press('Back')
  expect(await screen.findByText('2 of 3')).toBeInTheDocument()
  await press('Next')
  await press('Done')
  await waitFor(() => expect(stored[TOUR_DONE_KEY]).toBe(true))
  await userEvent.click(screen.getByRole('link', { name: 'Show again' }))
  expect(await screen.findByText('1 of 3')).toBeInTheDocument()
  // Asked for once: a reload or going back does not start it again.
  await waitFor(() => expect(router.state.location.search).toEqual({}))
})

test('without a term it does not speak of the courses as if they were there', async () => {
  renderWithRouter(<Page term={false} />)
  expect(await screen.findByText(/Once you add a term/)).toBeInTheDocument()
  expect(screen.getByText('1 of 2')).toBeInTheDocument()
})
