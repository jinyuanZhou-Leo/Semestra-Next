import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { academicsHandlers, course, defaultWorld } from '@/modules/academics/test-data'
import { API, renderWithRouter, server } from '@/test-utils'
import { PromptEditor } from './PromptEditor'

// A pass-through mock: the dictionary is the real `pinyin-pro`, held until the test lets it in.
const dictionary = vi.hoisted(() => {
  let release = () => {}
  const arrived = new Promise<void>((resolve) => (release = resolve))
  return { imports: 0, arrived, release }
})
vi.mock('pinyin-pro', async (importOriginal) => {
  dictionary.imports += 1
  await dictionary.arrived
  return importOriginal()
})

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

test('@ with initials waits for the dictionary: Enter sends nothing, then the course appears', async () => {
  const world = defaultWorld()
  server.use(
    http.get(`${API}/programs/p1/courses`, () =>
      HttpResponse.json({
        items: [
          ...world.courses,
          course({ id: 'cz', title: '高等数学', code: null, term_ids: ['t2'] }),
        ],
      }),
    ),
    http.get(`${API}/programs/p1/file-names`, () => HttpResponse.json({ items: [] })),
    ...academicsHandlers(world),
  )
  const sent = vi.fn<() => void>()
  renderWithRouter(
    <PromptEditor label="Message" programId="p1" onChange={() => {}} onEnter={sent} />,
  )
  const user = userEvent.setup()
  const input = await screen.findByRole('textbox', { name: 'Message' })
  await user.click(input)
  await user.keyboard('@')
  await screen.findAllByRole('option')
  await user.keyboard('gdsx')

  // Not matched yet: the menu stays open with a loading row, and Enter does not send.
  expect(await screen.findByText('Loading…')).toBeInTheDocument()
  await waitFor(() => expect(dictionary.imports).toBe(1))
  await user.keyboard('{Enter}')
  expect(sent).not.toHaveBeenCalled()
  expect(screen.getByText('Loading…')).toBeInTheDocument()

  dictionary.release()
  expect(await screen.findByRole('option', { name: /高等数学/ })).toBeInTheDocument()
})
