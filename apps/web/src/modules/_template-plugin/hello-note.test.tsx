import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { API, renderWithQuery, server } from '@/test-utils'
import HelloNoteCard from './HelloNoteCard'
import { helloNoteCardSchema } from './schema'

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

const scope = { kind: 'course', courseId: 'c1', termId: 't1', programId: 'p1' } as const

function card(settings: Record<string, unknown>, size: 's' | 'm' | 'l' = 'm') {
  return renderWithQuery(
    <HelloNoteCard
      scope={scope}
      instanceId="i1"
      size={size}
      settings={helloNoteCardSchema.parse(settings)}
    />,
  )
}

test('a card created before a field existed still parses', () => {
  expect(helloNoteCardSchema.parse({})).toEqual({ title: '', text: '' })
})

test('every declared size has a design', () => {
  const small = card({ text: 'first\nsecond' }, 's')
  expect(screen.getByText('first')).toBeInTheDocument()
  expect(screen.queryByRole('textbox')).toBeNull()
  small.unmount()
  card({ text: 'first\nsecond' }, 'l')
  expect(screen.getByRole('textbox')).toHaveValue('first\nsecond')
})

test('typing updates the note at once, the line count follows the plugin setting, and the text is saved when the card goes away', async () => {
  const saved: unknown[] = []
  server.use(
    http.get(`${API}/me/settings/plugin.hello-note`, () =>
      HttpResponse.json({ values: { show_count: true } }),
    ),
    http.put(`${API}/layouts/cards/i1/settings`, async ({ request: req }) => {
      const { settings } = (await req.json()) as { settings: Record<string, unknown> }
      saved.push(settings)
      return HttpResponse.json({ instance_id: 'i1', card_id: 'hello.note', settings })
    }),
  )
  const view = card({ text: '' })
  await userEvent.type(screen.getByRole('textbox'), 'a{Enter}b')
  expect(screen.getByRole('textbox')).toHaveValue('a\nb')
  expect(await screen.findByText('2 lines')).toBeInTheDocument()
  // The text is still waiting for its delay: leaving sends it, and the save settles in the test.
  view.unmount()
  await waitFor(() => expect(saved).toEqual([{ title: '', text: 'a\nb' }]))
  await waitFor(() => expect(view.queryClient.isMutating()).toBe(0))
})

test('two cards do not share their text', () => {
  render(<div />)
  card({ text: 'one' }, 'l')
  card({ text: 'two' }, 'l')
  expect(screen.getAllByRole('textbox').map((box) => (box as HTMLTextAreaElement).value)).toEqual([
    'one',
    'two',
  ])
})
