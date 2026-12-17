import type { AgentCallOut, AgentSessionDetail } from '@semestra/api-client'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { academicsHandlers, defaultWorld } from '@/modules/academics/test-data'
import { API, renderWithRouter, server } from '@/test-utils'
import { Conversation } from './components/Conversation'
import { preloadMarkdown } from './components/Markdown'

// The edit form's code arrives when the test lets it (its own file: once loaded, it stays).
const gate = vi.hoisted(() => {
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  return { held, release: () => release() }
})
vi.mock('./components/EditForm', async (importOriginal) => {
  await gate.held
  return importOriginal()
})

beforeAll(async () => {
  server.listen({ onUnhandledFrame: 'error' })
  await preloadMarkdown()
})
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

const NOW = '2026-10-19T12:00:00Z'

const call: AgentCallOut = {
  id: 'pr1',
  session_id: 's1',
  message_id: 'a1',
  position: 0,
  card: true,
  write: true,
  changed: false,
  citations: [],
  call_id: 'call1',
  capability: 'grading.assessment.update',
  effect: 'write',
  args: { assessment_id: 'as1', score_percentage: 90 },
  input_schema: {
    properties: {
      assessment_id: { type: 'string', title: 'Assessment Id' },
      score_percentage: { anyOf: [{ type: 'number' }, { type: 'null' }], title: 'Score' },
    },
  },
  preview: {
    target: 'Lab 3 · APS105H1 Computer Fundamentals',
    changes: [
      {
        field: 'score_percentage',
        before: null,
        after: 90,
        shown: { before: { k: 'none' }, after: { k: 'text', v: '90' } },
      },
    ],
    link: { to: '/p/p1/c/c1/grades', page: 'grades' },
  },
  status: 'pending',
  result: null,
  error_code: null,
  created_at: NOW,
  decided_at: null,
  executed_at: null,
}

const detail: AgentSessionDetail = {
  session: {
    id: 's1',
    title: null,
    program_id: 'p1',
    scope: { program_id: 'p1', term_id: null },
    model: null,
    pinned: false,
    temporary: false,
    created_at: NOW,
    updated_at: NOW,
    archived_at: null,
  },
  messages: [
    {
      id: 'u1',
      role: 'user',
      content: [{ type: 'text', text: 'I got 18/20 on Lab 3' }],
      model: null,
      input_tokens: null,
      output_tokens: null,
      created_at: NOW,
    },
    {
      id: 'a1',
      role: 'assistant',
      content: [],
      model: null,
      input_tokens: null,
      output_tokens: null,
      created_at: NOW,
    },
  ],
  calls: [call],
  attachments: [],
  generating: false,
}

test('Edit keeps the change shown until the form can replace it', async () => {
  server.use(
    http.get(`${API}/agent/sessions/:id`, () => HttpResponse.json(detail)),
    http.get(`${API}/agent/sessions/:id/events`, () => new HttpResponse(null, { status: 204 })),
    http.get(`${API}/agent/suggestions`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/agent/skills`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/programs/p1/file-names`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/me/settings/assistant`, () =>
      HttpResponse.json({ namespace: 'assistant', values: {}, inherited: {} }),
    ),
    http.get(`${API}/ai/providers`, () => HttpResponse.json({ items: [] })),
    ...academicsHandlers(defaultWorld()),
  )
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  const card = await screen.findByLabelText('Update an assessment')
  await userEvent.click(within(card).getByRole('button', { name: 'Edit' }))

  // The form's code has not arrived: the change and its buttons are still there.
  expect(within(card).getByText('90')).toBeInTheDocument()
  expect(within(card).getByRole('button', { name: 'Approve' })).toBeInTheDocument()

  gate.release()
  expect(await within(card).findByRole('spinbutton', { name: /Score/ })).toBeInTheDocument()
  expect(within(card).queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument()
})
