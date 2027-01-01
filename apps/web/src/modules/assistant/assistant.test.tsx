import 'fake-indexeddb/auto'
import type {
  ItemOut,
  AgentMessageOut,
  AgentScope,
  AgentCallOut,
  AgentSessionDetail,
  AgentSessionOut,
} from '@semestra/api-client'
import { QueryClientProvider } from '@tanstack/react-query'
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  useNavigate,
} from '@tanstack/react-router'
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { delay, http, HttpResponse } from 'msw'
import { useEffect, useState } from 'react'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { academicsHandlers, course, defaultWorld } from '@/modules/academics/test-data'
import { API, newQueryClient, renderWithRouter, server, user as signedIn } from '@/test-utils'
import { countRenders, whenIdle } from '@/test-render-count'
import { ModuleRegistry } from '@/app/registry'
import academics from '@/modules/academics/manifest'
import auth from '@/modules/auth/manifest'
import settings from '@/modules/settings/manifest'
import { routeTree } from '@/routeTree.gen'
import { forgetKeptQueries, installKeptQueries, loadKeptQueries } from '@/app/kept-queries'
import { prefetchUiPrefs } from '@/app/ui-pref'
import { createStore, set } from 'idb-keyval'
import { SidebarProvider } from '@/ui/sidebar'
import { Toaster } from '@/ui/sonner'
import { AssistantPage } from './components/AssistantPage'
import { Conversation } from './components/Conversation'
import FilePanel from './components/FilePanel'
import manifest from './manifest'
import { conversationDrafts } from './drafts'
import { promptDoc } from './prompt'
import { panel } from './store'
import { preloadMarkdown } from './components/Markdown'
import { Remembered } from './components/Remembered'
import { groupSessions, SessionList } from './components/SessionList'
import { ApprovalsSection } from './settings/ApprovalsSection'
import { MemorySection } from './settings/MemorySection'
import { usePageScope } from './scope'
import { useChat } from './use-chat'
import { type AgentEvent, type RememberedMemory, streamAgent } from './stream'
import { applyEvent, buildItems, lastTypedUser, restartFrom, withEditedMessage } from './transcript'

beforeAll(async () => {
  // The answer renderer is a large lazy chunk: imported cold inside a test, it can outlast
  // `findBy*`'s wait while the conversation still shows its loading state.
  await preloadMarkdown()
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const NOW = '2026-10-19T12:00:00Z'

function session(overrides: Partial<AgentSessionOut> = {}): AgentSessionOut {
  return {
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
    ...overrides,
  }
}

/** A call that ran without a card (a read). */
function toolCall(overrides: Partial<AgentCallOut> = {}): AgentCallOut {
  return {
    id: `row-${overrides.call_id ?? 'c1'}`,
    session_id: 's1',
    message_id: 'a1',
    position: 0,
    call_id: 'c1',
    capability: 'grading.assessment.find',
    effect: 'read',
    args: {},
    card: false,
    input_schema: null,
    preview: null,
    status: 'executed',
    error_code: null,
    write: false,
    changed: false,
    result: null,
    citations: [],
    created_at: NOW,
    decided_at: null,
    executed_at: null,
    ...overrides,
  }
}

/** A write's confirmation card. */
function proposal(overrides: Partial<AgentCallOut> = {}): AgentCallOut {
  return {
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
    ...overrides,
  }
}

/** One event as `[name, data]`, typed like the server's. */
type Wire = { [E in AgentEvent as E['event']]: [E['event'], E['data']] }[AgentEvent['event']]

function sse(events: Wire[]): Response {
  const body = events.map(
    ([name, data]) => `event: ${name}\r\ndata: ${JSON.stringify(data)}\r\n\r\n`,
  )
  return new Response(body.join(''), { headers: { 'Content-Type': 'text/event-stream' } })
}

type Server = {
  detail: AgentSessionDetail
  sent: { path: string; body: Record<string, unknown> }[]
  /** What the next streaming request answers with; it also updates `detail`. */
  reply: (path: string, body: Record<string, unknown>) => Response
}

let srv: Server

function msg(id: string, role: AgentMessageOut['role'], content: Record<string, unknown>[]) {
  return {
    id,
    role,
    content,
    model: null,
    input_tokens: null,
    output_tokens: null,
    created_at: NOW,
  }
}

let assistantSettings: Record<string, unknown> = {}

beforeEach(() => {
  panel.reset()
  assistantSettings = {}
  srv = {
    detail: { session: session(), messages: [], calls: [], attachments: [], generating: false },
    sent: [],
    reply: () => sse([]),
  }
  const world = defaultWorld()
  server.use(
    http.get(`${API}/ai/status`, () =>
      HttpResponse.json({
        items: [
          {
            purpose: 'chat',
            available: true,
            source: 'default',
            provider_id: 'pv1',
            provider_kind: 'anthropic',
            provider_name: 'Anthropic',
            model: 'm',
          },
        ],
      }),
    ),
    http.get(`${API}/agent/suggestions`, () =>
      HttpResponse.json({
        items: [
          { key: 'generic:week_deadlines', code: 'week_deadlines', params: {}, text: null },
          { key: 'history:0', code: 'history', params: {}, text: 'Explain recursion again' },
        ],
      }),
    ),
    http.get(`${API}/agent/skills`, () =>
      HttpResponse.json({
        items: [
          {
            name: 'record-grades',
            title: { en: 'Record grades', 'zh-CN': '录入成绩' },
            command: '/grade',
            description: 'Record scores',
            module: 'grading',
          },
          {
            name: 'grade-planning',
            title: { en: 'Plan grades', 'zh-CN': '成绩规划' },
            command: '/plan',
            description: 'Plan grades',
            module: 'grading',
          },
        ],
      }),
    ),
    http.get(`${API}/programs/p1/file-names`, () =>
      HttpResponse.json({
        items: [
          {
            id: 'f1',
            course_id: 'c2',
            display_name: 'Syllabus.pdf',
            mime_type: 'application/pdf',
            updated_at: NOW,
          },
        ],
      }),
    ),
    http.post(`${API}/agent/sessions`, () => HttpResponse.json(srv.detail.session)),
    http.get(`${API}/agent/sessions`, () => HttpResponse.json({ items: [srv.detail.session] })),
    http.get(`${API}/agent/sessions/:id`, () => HttpResponse.json(srv.detail)),
    http.get(`${API}/agent/sessions/:id/events`, () => new HttpResponse(null, { status: 204 })),
    http.get(`${API}/agent/routines`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/me/settings/assistant`, () =>
      HttpResponse.json({ namespace: 'assistant', values: assistantSettings, inherited: {} }),
    ),
    http.post(`${API}/agent/sessions/s1/*`, async ({ request }) => {
      const path = new URL(request.url).pathname
      const body = (await request.json()) as Record<string, unknown>
      srv.sent.push({ path, body })
      return srv.reply(path, body)
    }),
    http.get(`${API}/ai/providers`, () => HttpResponse.json({ items: [] })),
    ...academicsHandlers(world),
  )
})

/** The input, once the AI status has loaded and it accepts text. */
async function messageInput() {
  const input = await screen.findByRole('textbox', { name: 'Message' })
  await waitFor(() => expect(input).toBeEnabled())
  return input
}

/** A new conversation that, like the panel, shows the session once it is created. */
function Host({
  pageScope,
  onCreated,
  question,
}: {
  pageScope: AgentScope
  onCreated: (id: string) => void
  question?: { text: string; key: number }
}) {
  const [id, setId] = useState<string | null>(null)
  return (
    <Conversation
      sessionId={id}
      pageScope={pageScope}
      question={question}
      onCreated={(created) => {
        onCreated(created)
        setId(created)
      }}
    />
  )
}

function renderConversation(pageScope: AgentScope = { program_id: 'p1', term_id: 't2' }) {
  let created: string | null = null
  const view = renderWithRouter(
    <Host
      pageScope={pageScope}
      onCreated={(id) => {
        created = id
      }}
    />,
  )
  return { ...view, created: () => created }
}

test('reads server-sent events across chunks, skips keep-alives and keeps the last id', async () => {
  server.use(
    http.post(`${API}/agent/sessions/s1/messages`, () => {
      const chunks = [
        'id: g:0\r\nevent: text_delta\r\ndata: {"message_id":"a","text":"Hi"}\r\n\r\n: ping\r\n\r\n',
        'id: g:1\r\nevent: tit',
        'le\ndata: {"title":"Lab"}\n\n',
      ]
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk))
          controller.close()
        },
      })
      return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
    }),
  )
  const events: AgentEvent[] = []
  let lastId = ''
  await streamAgent(
    '/agent/sessions/s1/messages',
    {},
    (event) => events.push(event),
    (id) => {
      lastId = id
    },
  )
  expect(events).toEqual([
    { event: 'text_delta', data: { message_id: 'a', text: 'Hi' } },
    { event: 'title', data: { title: 'Lab' } },
  ])
  expect(lastId).toBe('g:1')
})

test('following a turn from its start rebuilds what came after its first row', () => {
  const detail: AgentSessionDetail = {
    session: session(),
    messages: [
      msg('u1', 'user', [{ type: 'text', text: 'Hi' }]),
      msg('a1', 'assistant', [{ type: 'text', text: 'Hel' }]),
    ],
    calls: [],
    attachments: [],
    generating: true,
  }
  let next = restartFrom(detail, 'u1')
  for (const event of [
    { event: 'message_start', data: { message_id: 'a1' } },
    { event: 'text_delta', data: { message_id: 'a1', text: 'Hello' } },
  ] as AgentEvent[])
    next = applyEvent(next, event)
  expect(buildItems(next, true).at(-1)).toMatchObject({ kind: 'assistant', answer: 'Hello' })
  // A row this copy does not have yet: nothing is dropped.
  expect(restartFrom(detail, 'unknown')).toBe(detail)
})

test('a reloaded page follows the turn still running on the server', async () => {
  srv.detail.generating = true
  srv.detail.messages = [
    msg('u1', 'user', [{ type: 'text', text: 'Hi' }]),
    msg('a1', 'assistant', [{ type: 'text', text: 'Partial' }]),
  ]
  let followed = 0
  server.use(
    http.get(`${API}/agent/sessions/s1/events`, () => {
      followed++
      srv.detail.generating = false
      srv.detail.messages = [
        msg('u1', 'user', [{ type: 'text', text: 'Hi' }]),
        msg('a1', 'assistant', [{ type: 'text', text: 'Partial answer, now done.' }]),
      ]
      return sse([
        ['start', { after: 'u1' }],
        ['message_start', { message_id: 'a1' }],
        ['text_delta', { message_id: 'a1', text: 'Partial answer, now done.' }],
        [
          'message_end',
          { message_id: 'a1', stopped: false, input_tokens: null, output_tokens: null },
        ],
      ])
    }),
  )
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  expect(await screen.findByText('Partial answer, now done.')).toBeInTheDocument()
  expect(screen.queryByText('Partial')).not.toBeInTheDocument()
  await screen.findByRole('button', { name: 'Send' })
  expect(followed).toBe(1)
})

test('a turn that starts as the followed one ends is followed too', async () => {
  // A card decided in another tab: its turn begins right after the last one ended.
  srv.detail.generating = true
  srv.detail.messages = [msg('u1', 'user', [{ type: 'text', text: 'Hi' }])]
  let followed = 0
  server.use(
    http.get(`${API}/agent/sessions/s1/events`, () => {
      followed++
      const done = followed === 2
      srv.detail.generating = !done
      srv.detail.messages = [
        msg('u1', 'user', [{ type: 'text', text: 'Hi' }]),
        msg('a1', 'assistant', [{ type: 'text', text: done ? 'Second turn.' : 'First turn.' }]),
      ]
      return sse([
        ['start', { after: 'u1' }],
        ['message_start', { message_id: 'a1' }],
        ['text_delta', { message_id: 'a1', text: done ? 'Second turn.' : 'First turn.' }],
        [
          'message_end',
          { message_id: 'a1', stopped: false, input_tokens: null, output_tokens: null },
        ],
      ])
    }),
  )
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  expect(await screen.findByText('Second turn.')).toBeInTheDocument()
  await screen.findByRole('button', { name: 'Send' })
  expect(followed).toBe(2)
})

test('following a turn the server refuses is not retried', async () => {
  srv.detail.generating = true
  srv.detail.messages = [msg('u1', 'user', [{ type: 'text', text: 'Hi' }])]
  let followed = 0
  server.use(
    http.get(`${API}/agent/sessions/s1/events`, () => {
      followed++
      return HttpResponse.json({ error: { code: 'common.not_found', params: {} } }, { status: 404 })
    }),
  )
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  await waitFor(() => expect(followed).toBe(1))
  await new Promise((resolve) => setTimeout(resolve, 2500))
  expect(followed).toBe(1)
})

test('a decided card shows as done or failed, with its names', () => {
  const detail: AgentSessionDetail = {
    session: session(),
    messages: [
      msg('u1', 'user', [{ type: 'text', text: 'Lab 3 is 90' }]),
      msg('a1', 'assistant', []),
    ],
    calls: [
      proposal({
        status: 'executed',
        changed: true,
        input_schema: null,
        display: { target: ['Lab 3'] },
      }),
      proposal({
        id: 'pr2',
        call_id: 'call2',
        position: 1,
        status: 'failed',
        error_code: 'common.not_found',
        input_schema: null,
      }),
    ],
    attachments: [],
    generating: false,
  }
  const item = buildItems(detail).at(-1)
  if (item?.kind !== 'assistant') throw new Error('expected an answer')
  expect(item.steps.map((s) => [s.status, s.errorCode, s.display, s.changed])).toEqual([
    ['done', null, { target: ['Lab 3'] }, true],
    ['error', 'common.not_found', null, false],
  ])
})

test('streamed events build the answer, its steps and the confirmation card', () => {
  let detail: AgentSessionDetail = {
    session: session(),
    messages: [msg('u1', 'user', [{ type: 'text', text: 'I got 18/20 on Lab 3' }])],
    calls: [],
    attachments: [],
    generating: true,
  }
  for (const event of [
    { event: 'message_start', data: { message_id: 'a1' } },
    { event: 'text_delta', data: { message_id: 'a1', text: 'Found ' } },
    { event: 'text_delta', data: { message_id: 'a1', text: 'it.' } },
    {
      event: 'message_end',
      data: { message_id: 'a1', stopped: false, input_tokens: null, output_tokens: null },
    },
    {
      event: 'call',
      data: toolCall({ call_id: 'c0', capability: 'grading.assessment.list', status: 'called' }),
    },
    { event: 'call', data: proposal({ position: 1, status: 'called' }) },
    {
      event: 'call',
      data: toolCall({ call_id: 'c0', capability: 'grading.assessment.list' }),
    },
    { event: 'call', data: proposal({ position: 1 }) },
    { event: 'title', data: { title: 'Lab 3 score' } },
  ] as const) {
    detail = applyEvent(detail, event)
  }
  const items = buildItems(detail)
  expect(items.map((i) => i.kind)).toEqual(['user', 'assistant'])
  const answer = items[1]
  // Words said before calling tools are part of the thinking, not the reply.
  expect(answer?.kind === 'assistant' && answer.answer).toBe('')
  expect(answer?.kind === 'assistant' && answer.process.map((e) => e.kind)).toEqual([
    'text',
    'step',
    'step',
  ])
  expect(answer?.kind === 'assistant' && answer.steps.map((s) => s.status)).toEqual([
    'done',
    'waiting',
  ])
  expect(answer?.kind === 'assistant' && answer.proposals).toHaveLength(1)
  expect(detail.session.title).toBe('Lab 3 score')
})

test('a call id used again in a later answer pairs with that answer', () => {
  // Ids are the provider's: Kimi K2 numbers them per response, so two answers both say call_0.
  const detail: AgentSessionDetail = {
    session: session(),
    messages: [
      msg('u1', 'user', [{ type: 'text', text: '9' }]),
      msg('a1', 'assistant', []),
      msg('t1', 'tool', []),
      msg('a2', 'assistant', [{ type: 'text', text: 'That failed.' }]),
      msg('u2', 'user', [{ type: 'text', text: '10' }]),
      msg('a3', 'assistant', []),
    ],
    calls: [
      proposal({ id: 'pr1', message_id: 'a1', call_id: 'call_0', status: 'failed' }),
      proposal({ id: 'pr2', message_id: 'a3', call_id: 'call_0', status: 'pending' }),
    ],
    attachments: [],
    generating: false,
  }
  const [, first, , second] = buildItems(detail)
  expect(first?.kind === 'assistant' && first.steps.map((s) => [s.status, s.proposal?.id])).toEqual(
    [['error', 'pr1']],
  )
  expect(
    second?.kind === 'assistant' && second.steps.map((s) => [s.status, s.proposal?.id]),
  ).toEqual([['waiting', 'pr2']])
})

test('the messages of one answer form one item that sums how long the model worked', () => {
  const detail: AgentSessionDetail = {
    session: session(),
    messages: [
      msg('u1', 'user', [{ type: 'text', text: 'When is Lab 3 due?' }]),
      msg('a1', 'assistant', [
        { type: 'reasoning', text: 'Look it up.' },
        { type: 'text', text: 'Let me check.' },
        { type: 'timing', thinking_ms: 2400 },
      ]),
      msg('t1', 'tool', []),
      msg('a2', 'assistant', [
        { type: 'reasoning', text: 'Friday.' },
        { type: 'text', text: 'Lab 3 is due Friday.' },
        { type: 'timing', thinking_ms: 600 },
      ]),
    ],
    calls: [toolCall()],
    attachments: [],
    generating: false,
  }
  const [, answer] = buildItems(detail)
  expect(answer).toMatchObject({
    kind: 'assistant',
    id: 'a1',
    lastId: 'a2',
    answer: 'Lab 3 is due Friday.',
    thinkingMs: 3000,
  })
  expect(answer?.kind === 'assistant' && answer.process.map((e) => e.kind)).toEqual([
    'reasoning',
    'text',
    'step',
    'reasoning',
  ])
})

test('an answer keeps streaming when the transcript is re-read mid-answer', () => {
  // A refetch returns the server copy, which has no row for the answer being written yet.
  const stored: AgentSessionDetail = {
    session: session(),
    messages: [msg('u1', 'user', [{ type: 'text', text: 'Hi' }])],
    calls: [],
    attachments: [],
    generating: true,
  }
  const detail = applyEvent(stored, {
    event: 'text_delta',
    data: { message_id: 'a1', text: 'Hello' },
  })
  const [, answer] = buildItems(detail)
  expect(answer?.kind === 'assistant' && answer.answer).toBe('Hello')
  expect(
    applyEvent(stored, {
      event: 'message_end',
      data: { message_id: 'a1', stopped: false, input_tokens: null, output_tokens: null },
    }).messages,
  ).toHaveLength(1)
})

test("regenerating cuts after the user's own message, not after a note", () => {
  // The server decides what can be regenerated; the optimistic cut must match its boundary.
  const messages = [
    msg('u1', 'user', [{ type: 'text', text: 'hi' }]),
    msg('a1', 'assistant', [{ type: 'text', text: 'first' }]),
    msg('n1', 'user', [{ type: 'note', text: 'paused' }]),
    msg('a2', 'assistant', [{ type: 'text', text: 'more' }]),
  ]
  expect(lastTypedUser(messages)).toBe(0)
  expect(lastTypedUser([])).toBe(-1)
})

test('a question streams in as Markdown', async () => {
  srv.reply = () => {
    srv.detail.messages = [
      msg('u1', 'user', [{ type: 'text', text: 'Hello' }]),
      msg('a1', 'assistant', [{ type: 'text', text: 'Hi **there**' }]),
    ]
    return sse([
      ['message_start', { message_id: 'a1' }],
      ['text_delta', { message_id: 'a1', text: 'Hi **the' }],
      ['text_delta', { message_id: 'a1', text: 're**' }],
      ['message_end', { message_id: 'a1', stopped: false, input_tokens: 1, output_tokens: 1 }],
    ])
  }
  const view = renderConversation()
  const input = await messageInput()
  await userEvent.type(input, 'Hello{Enter}')
  expect(
    await screen.findByText('there', { selector: '[data-streamdown=strong]' }),
  ).toBeInTheDocument()
  expect(view.created()).toBe('s1')
  expect(srv.sent[0]).toMatchObject({
    path: '/agent/sessions/s1/messages',
    body: { text: 'Hello' },
  })
  expect(input.textContent).toBe('')
})

/** The user's sent messages in the transcript (not the text in the input). */
const sentBubbles = (text: string) =>
  screen.queryAllByText(text).filter((el) => !el.closest('[role="textbox"]'))

test("a new conversation's first message and Thinking show before the conversation exists", async () => {
  let create: () => void = () => {}
  server.use(
    http.post(
      `${API}/agent/sessions`,
      () =>
        new Promise<Response>((resolve) => {
          create = () => resolve(HttpResponse.json(srv.detail.session))
        }),
    ),
  )
  srv.reply = () => {
    srv.detail.messages = [
      msg('u1', 'user', [{ type: 'text', text: 'Hello' }]),
      msg('a1', 'assistant', [{ type: 'text', text: 'Hi there' }]),
    ]
    return sse([
      ['start', { after: 'u1' }],
      ['message_start', { message_id: 'a1' }],
      ['text_delta', { message_id: 'a1', text: 'Hi there' }],
      ['message_end', { message_id: 'a1', stopped: false, input_tokens: 1, output_tokens: 1 }],
    ])
  }
  const view = renderConversation()
  const input = await messageInput()
  await userEvent.type(input, 'Hello{Enter}')
  // The conversation is still being created.
  const [bubble] = sentBubbles('Hello')
  expect(bubble).toBeDefined()
  expect(screen.getByText('Thinking…')).toBeInTheDocument()
  expect(input.textContent).toBe('')
  expect(view.created()).toBeNull()

  create()
  expect(await screen.findByText('Hi there')).toBeInTheDocument()
  expect(view.created()).toBe('s1')
  expect(srv.sent[0]).toMatchObject({ path: '/agent/sessions/s1/messages' })
  // The server copy (message `u1`) took the sent message's place: the same bubble, not a new one.
  await waitFor(() => expect(screen.queryByText('Thinking…')).not.toBeInTheDocument())
  const after = sentBubbles('Hello')
  expect(after).toHaveLength(1)
  expect(after[0]).toBe(bubble)
})

test('when the new conversation cannot be created, the message goes back into the input', async () => {
  server.use(
    http.post(`${API}/agent/sessions`, () =>
      HttpResponse.json(
        { error: { code: 'common.internal', params: {}, request_id: 'r' } },
        { status: 500 },
      ),
    ),
  )
  const view = renderConversation()
  const input = await messageInput()
  await userEvent.type(input, 'Hello{Enter}')
  expect(await screen.findByText('Something went wrong. Try again.')).toBeInTheDocument()
  expect(sentBubbles('Hello')).toEqual([])
  expect(screen.queryByText('Thinking…')).not.toBeInTheDocument()
  await waitFor(() => expect(input.textContent).toBe('Hello'))
  expect(view.created()).toBeNull()
  expect(srv.sent).toEqual([])
})

test('Stop while the new conversation is created sends nothing and puts the message back', async () => {
  let create: () => void = () => {}
  server.use(
    http.post(
      `${API}/agent/sessions`,
      () =>
        new Promise<Response>((resolve) => {
          create = () => resolve(HttpResponse.json(srv.detail.session))
        }),
    ),
  )
  const view = renderConversation()
  const input = await messageInput()
  await userEvent.type(input, 'Hello{Enter}')
  expect(sentBubbles('Hello')).toHaveLength(1)
  // No turn yet, so nothing to tell the server: the stop is only this page's.
  await userEvent.click(screen.getByRole('button', { name: 'Stop' }))
  expect(sentBubbles('Hello')).toEqual([])
  expect(screen.queryByText('Thinking…')).not.toBeInTheDocument()
  await waitFor(() => expect(input.textContent).toBe('Hello'))

  // The conversation it was creating arrives empty, and the message is not sent into it.
  create()
  await waitFor(() => expect(view.created()).toBe('s1'))
  await whenIdle()
  expect(srv.sent).toEqual([])
  expect(sentBubbles('Hello')).toEqual([])
  expect(input.textContent).toBe('Hello')
})

test('Stop while the new conversation is created shows no error when the creation then fails', async () => {
  let fail: () => void = () => {}
  server.use(
    http.post(
      `${API}/agent/sessions`,
      () =>
        new Promise<Response>((resolve) => {
          fail = () =>
            resolve(
              HttpResponse.json(
                { error: { code: 'common.internal', params: {}, request_id: 'r' } },
                { status: 500 },
              ),
            )
        }),
    ),
  )
  renderConversation()
  const input = await messageInput()
  await userEvent.type(input, 'Hello{Enter}')
  await userEvent.click(screen.getByRole('button', { name: 'Stop' }))
  await waitFor(() => expect(input.textContent).toBe('Hello'))
  fail()
  await whenIdle()
  expect(screen.queryByText('Something went wrong. Try again.')).not.toBeInTheDocument()
  expect(srv.sent).toEqual([])
})

test("the first message keeps its attachments when the conversation's creation had already begun", async () => {
  let create: (() => void) | null = null
  let answer: (() => void) | null = null
  server.use(
    http.post(
      `${API}/agent/sessions`,
      () =>
        new Promise<Response>((resolve) => {
          create = () => resolve(HttpResponse.json(srv.detail.session))
        }),
    ),
    http.post(
      `${API}/agent/sessions/s1/messages`,
      () =>
        new Promise<Response>((resolve) => {
          answer = () => resolve(sse([]))
        }),
    ),
  )
  const client = newQueryClient()
  const { result } = renderHook(() => useChat(null, () => {}), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  })
  // An upload started the creation; the file is in by the time the message goes.
  const creating = result.current.ensureSession(null)
  let sending: Promise<boolean> = Promise.resolve(false)
  act(() => {
    sending = result.current.send({ text: 'See this', attachmentIds: ['att1'] })
  })
  await waitFor(() => expect(create).not.toBeNull())
  create!()
  await act(() => creating)
  await waitFor(() => expect(result.current.detail?.session.id).toBe('s1'))
  await waitFor(() =>
    expect(result.current.detail?.messages.at(-1)?.content).toEqual([
      { type: 'text', text: 'See this' },
      { type: 'file_ref', attachment_id: 'att1', name: '' },
    ]),
  )
  await waitFor(() => expect(answer).not.toBeNull())
  answer!()
  await act(() => sending)
})

test('the temporary chat button turns the empty state into its explanation', async () => {
  renderConversation()
  await messageInput()
  expect(await screen.findByText('New conversation')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Temporary chat' }))
  expect(screen.getByRole('button', { name: 'Temporary chat' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  expect(screen.getByText(/won't read your memories/)).toBeInTheDocument()
  expect(screen.queryByText('New conversation')).not.toBeInTheDocument()
})

test('at the monthly AI limit the input waits and the notice leads to the limit', async () => {
  server.use(
    http.get(`${API}/ai/status`, () =>
      HttpResponse.json({
        items: [
          {
            purpose: 'chat',
            available: true,
            source: 'default',
            provider_id: 'pv1',
            provider_kind: 'anthropic',
            provider_name: 'Anthropic',
            model: 'm',
            usage_limited: true,
          },
        ],
        usage_limit: { monthly_limit_usd: 5, spent_usd: 5, reached: true, resets_on: '2026-02-01' },
      }),
    ),
  )
  const { router } = renderConversation()
  expect(await screen.findByText("This month's AI usage limit is reached")).toBeInTheDocument()
  expect(screen.getByText(/resumes on Feb 1, 2026/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  await userEvent.click(screen.getByRole('button', { name: 'Adjust limit' }))
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ settings: 'account/ai-usage' }),
  )
})

test('a write waits on a card: approving sends the decision and shows the result', async () => {
  srv.reply = (path) => {
    if (path.endsWith('/messages')) {
      srv.detail.messages = [
        msg('u1', 'user', [{ type: 'text', text: 'I got 18/20 on Lab 3' }]),
        msg('a1', 'assistant', []),
      ]
      srv.detail.calls = [proposal()]
      return sse([
        ['message_start', { message_id: 'a1' }],
        [
          'message_end',
          { message_id: 'a1', stopped: false, input_tokens: null, output_tokens: null },
        ],
        ['call', proposal({ status: 'called' })],
        ['call', proposal()],
      ])
    }
    const done = proposal({ status: 'executed', changed: true, decided_at: NOW, executed_at: NOW })
    srv.detail.calls = [done]
    srv.detail.messages.push(
      msg('t1', 'tool', []),
      msg('a2', 'assistant', [{ type: 'text', text: 'Recorded 90%.' }]),
    )
    return sse([
      ['call', { ...done, status: 'executing', changed: false }],
      ['call', done],
      ['message_start', { message_id: 'a2' }],
      ['text_delta', { message_id: 'a2', text: 'Recorded 90%.' }],
      [
        'message_end',
        { message_id: 'a2', stopped: false, input_tokens: null, output_tokens: null },
      ],
    ])
  }
  renderConversation()
  await userEvent.type(await messageInput(), 'I got 18/20 on Lab 3{Enter}')
  const card = await screen.findByLabelText('Update an assessment')
  expect(within(card).getByText('Lab 3 · APS105H1 Computer Fundamentals')).toBeInTheDocument()
  expect(within(card).getByText('Score (%)')).toBeInTheDocument()
  expect(within(card).getByText('90')).toBeInTheDocument()

  await userEvent.click(
    within(card).getByRole('checkbox', { name: "Don't ask again for “Update an assessment”" }),
  )
  await userEvent.click(within(card).getByRole('button', { name: 'Approve' }))
  expect(await screen.findByText('Recorded 90%.')).toBeInTheDocument()
  expect(srv.sent[1]).toMatchObject({
    path: '/agent/sessions/s1/proposals/pr1:decide',
    body: { decision: 'approve', remember: true },
  })
  // Answered, the card becomes a receipt under the answer: what changed and where to see it.
  await waitFor(() => expect(card).not.toBeInTheDocument())
  const receipts = await screen.findByRole('region', { name: 'Changes' })
  expect(receipts).toHaveTextContent(
    /^Done: Lab 3 · APS105H1 Computer FundamentalsUpdate an assessment · Score \(%\) 90Open$/,
  )
  // And a step line in the folded thinking block, which opens to what changed and where.
  await userEvent.click(await screen.findByRole('button', { name: 'Thought process' }))
  const stepLine = await screen.findByRole('button', { name: /Update an assessment/ })
  // The line names what the step was about, without the "Ran" prefix.
  expect(stepLine).toHaveTextContent(
    /^Update an assessment Lab 3 · APS105H1 Computer Fundamentals$/,
  )
  await userEvent.click(stepLine)
  expect(screen.getByText('90')).toBeInTheDocument()
  expect(screen.getAllByRole('button', { name: /^Open/ })).toHaveLength(2)
})

test('the card takes the place of the input; typing tells Sem what to do instead', async () => {
  srv.detail.messages = [
    msg('u1', 'user', [{ type: 'text', text: 'Delete Lab 3' }]),
    msg('a1', 'assistant', []),
  ]
  srv.detail.calls = [
    proposal({ capability: 'grading.assessment.delete', effect: 'destructive', preview: null }),
  ]
  srv.reply = () => sse([])
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  const card = await screen.findByLabelText('Delete an assessment')
  expect(screen.queryByRole('textbox', { name: 'Message' })).not.toBeInTheDocument()
  // Deleting can never be approved for good; its button says what it does.
  expect(within(card).queryByRole('checkbox')).not.toBeInTheDocument()
  expect(within(card).getByRole('button', { name: 'Delete' })).toBeInTheDocument()
  await userEvent.type(
    within(card).getByRole('textbox', { name: 'Or tell Sem what to do instead…' }),
    'Wrong lab{Enter}',
  )
  await waitFor(() =>
    expect(srv.sent[0]).toMatchObject({ body: { decision: 'reject', reason: 'Wrong lab' } }),
  )
})

function taskProposal(id: string, title: string): AgentCallOut {
  return proposal({
    id,
    call_id: id,
    capability: 'tasks.item.create',
    args: { program_id: 'p1', title },
    input_schema: { properties: { title: { type: 'string', title: 'Title' } } },
    preview: {
      target: 'ECE110H1',
      changes: [{ field: 'title', after: title, shown: { after: { k: 'text', v: title } } }],
    },
  })
}

test('changes of the same kind wait on one card, approved together', async () => {
  srv.detail.messages = [
    msg('u1', 'user', [{ type: 'text', text: 'Add my readings' }]),
    msg('a1', 'assistant', []),
  ]
  srv.detail.calls = [taskProposal('pr1', 'Read ch. 1'), taskProposal('pr2', 'Read ch. 2')]
  srv.reply = () => sse([])
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  const card = await screen.findByLabelText('Add a task · 2 items')
  expect(within(card).getByText('Read ch. 1')).toBeInTheDocument()
  expect(within(card).getByText('Read ch. 2')).toBeInTheDocument()
  // One card, so nothing to page through; editing is for a single change.
  expect(within(card).queryByRole('button', { name: 'Next' })).not.toBeInTheDocument()
  expect(within(card).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
  await userEvent.click(
    within(card).getByRole('checkbox', { name: "Don't ask again for “Add a task”" }),
  )
  await userEvent.click(within(card).getByRole('button', { name: 'Approve 2' }))
  await waitFor(() =>
    expect(srv.sent[0]).toMatchObject({
      path: '/agent/sessions/s1/proposals:decide',
      body: {
        decisions: [
          { proposal_id: 'pr1', decision: 'approve', remember: true },
          { proposal_id: 'pr2', decision: 'approve', remember: true },
        ],
      },
    }),
  )
})

test('in a group, one change can be edited and another left out before approving the rest', async () => {
  srv.detail.messages = [
    msg('u1', 'user', [{ type: 'text', text: 'Add my readings' }]),
    msg('a1', 'assistant', []),
  ]
  srv.detail.calls = [taskProposal('pr1', 'Read ch. 1'), taskProposal('pr2', 'Read ch. 2')]
  srv.reply = () => sse([])
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  const card = await screen.findByLabelText('Add a task · 2 items')
  const edit = within(card).getAllByRole('button', { name: 'Edit this one' })[0] as HTMLElement
  // The fields load on demand: clicked before their code is there, they show once it arrives.
  await userEvent.click(edit)
  const title = await within(card).findByRole('textbox', { name: 'Title' })
  await userEvent.clear(title)
  await userEvent.type(title, 'Read ch. 1 again')
  await userEvent.click(within(card).getByRole('button', { name: 'Save' }))
  expect(within(card).getByText('Edited')).toBeInTheDocument()
  await userEvent.click(
    within(card).getAllByRole('button', { name: 'Leave this one out' })[1] as HTMLElement,
  )
  expect(within(card).getByText('Left out')).toBeInTheDocument()
  await userEvent.click(within(card).getByRole('button', { name: 'Approve 1' }))
  await waitFor(() =>
    expect(srv.sent[0]).toMatchObject({
      body: {
        decisions: [
          {
            proposal_id: 'pr1',
            decision: 'edit',
            args: { program_id: 'p1', title: 'Read ch. 1 again' },
          },
          { proposal_id: 'pr2', decision: 'reject' },
        ],
      },
    }),
  )
})

test('a change that ran without a card and failed says so under the answer', async () => {
  srv.detail.messages = [
    msg('u1', 'user', [{ type: 'text', text: 'Rename my reading' }]),
    msg('a1', 'assistant', []),
    msg('t1', 'tool', []),
    msg('a2', 'assistant', [{ type: 'text', text: 'I could not find it.' }]),
  ]
  srv.detail.calls = [
    toolCall({
      capability: 'tasks.item.update',
      effect: 'write',
      status: 'failed',
      error_code: 'common.not_found',
      write: true,
    }),
  ]
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  const receipts = await screen.findByRole('region', { name: 'Changes' })
  expect(receipts).toHaveTextContent(/^Didn't go through: Update a task/)
})

test('a declined change says so under the answer, without a link', async () => {
  srv.detail.messages = [
    msg('u1', 'user', [{ type: 'text', text: 'Add my reading' }]),
    msg('a1', 'assistant', []),
    msg('a2', 'assistant', [{ type: 'text', text: 'OK, I left it out.' }]),
  ]
  srv.detail.calls = [{ ...taskProposal('pr1', 'Read ch. 1'), status: 'rejected', decided_at: NOW }]
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  const receipts = await screen.findByRole('region', { name: 'Changes' })
  expect(receipts).toHaveTextContent(
    /^You declined this change: Read ch\. 1Add a task · You declined this change$/,
  )
  expect(within(receipts).queryByRole('button', { name: /Open/ })).not.toBeInTheDocument()
})

test('a commit lists what differs from what is there, and sends each choice', async () => {
  srv.detail.messages = [
    msg('u1', 'user', [{ type: 'text', text: 'Apply it' }]),
    msg('a1', 'assistant', []),
  ]
  srv.detail.calls = [
    proposal({
      capability: 'imports.session.commit',
      preview: {
        changes: [
          { field: 'import_assessment', after: 2, shown: { after: { k: 'text', v: '2' } } },
        ],
        conflicts: [
          {
            key: 'i1:title',
            subject: 'APS105H1',
            kind: 'overwrite',
            field: 'title',
            before: 'APS 105',
            after: 'Computer Fundamentals',
            shown: {
              before: { k: 'text', v: 'APS 105' },
              after: { k: 'text', v: 'Computer Fundamentals' },
            },
            keep: false,
          },
          {
            key: 'i2',
            subject: 'Lab 3',
            kind: 'duplicate',
            shown: { before: { k: 'none' }, after: { k: 'none' } },
            keep: true,
          },
        ],
      },
    }),
  ]
  srv.reply = () => sse([])
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  const card = await screen.findByLabelText('Apply an import')
  const title = within(card).getByRole('group', { name: 'APS105H1' })
  expect(within(title).getByRole('button', { name: 'Replace' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await userEvent.click(within(title).getByRole('button', { name: 'Keep' }))
  await userEvent.click(within(card).getByRole('button', { name: 'Approve' }))
  await waitFor(() =>
    expect(srv.sent[0]).toMatchObject({
      body: { decision: 'approve', keep: { 'i1:title': true } },
    }),
  )
})

test('a question is answered by picking an option, then shows with its answer', async () => {
  const asked = (status: string, result: unknown = null) =>
    proposal({
      capability: 'ask_user',
      args: {
        question: 'Which evenings?',
        options: [{ label: 'Mon and Tue', description: 'No classes' }, { label: 'Sunday' }],
        recommended: 0,
      },
      input_schema: null,
      preview: null,
      status: status as AgentCallOut['status'],
      result,
    })
  srv.detail.messages = [
    msg('u1', 'user', [{ type: 'text', text: 'Plan my study' }]),
    msg('a1', 'assistant', [{ type: 'text', text: 'A few ways work.' }]),
  ]
  srv.detail.calls = [asked('pending')]
  srv.reply = () => {
    srv.detail.calls = [asked('executed', { answer: 'Mon and Tue' })]
    return sse([['call', asked('executed', { answer: 'Mon and Tue' })]])
  }
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  const card = await screen.findByRole('group', { name: 'Which evenings?' })
  // What Sem said before asking stays in view.
  expect(screen.getByText('A few ways work.')).toBeInTheDocument()
  expect(within(card).getByText('Recommended')).toBeInTheDocument()
  await userEvent.click(within(card).getByRole('button', { name: 'Mon and Tue, No classes' }))
  await waitFor(() =>
    expect(srv.sent[0]).toMatchObject({
      path: '/agent/sessions/s1/proposals/pr1:decide',
      body: { decision: 'answer', answer: 'Mon and Tue' },
    }),
  )
  await waitFor(() => expect(card).not.toBeInTheDocument())
  expect(screen.getByText('Which evenings?')).toBeInTheDocument()
  expect(screen.getByText('Mon and Tue')).toBeInTheDocument()
  expect(await messageInput()).toBeInTheDocument()
})

test('/ picks skills and @ refers to a course or file, which works in its term', async () => {
  srv.reply = () => sse([])
  renderConversation({ program_id: 'p1', term_id: null })
  const input = await messageInput()
  await userEvent.type(input, '/gr')
  await userEvent.click(await screen.findByRole('option', { name: /Record grades/ }))
  // They become chips in the text.
  expect(input).toHaveTextContent(/^Record grades$/)

  await userEvent.type(input, 'from @syl')
  expect(await screen.findByRole('group', { name: 'Files' })).toBeInTheDocument()
  await userEvent.keyboard('{Enter}')
  expect(input).toHaveTextContent(/^Record grades from Syllabus.pdf$/)

  // Another skill, anywhere; the one already picked is not offered again.
  await userEvent.type(input, 'then /')
  expect(screen.queryByRole('option', { name: /Record grades/ })).not.toBeInTheDocument()
  await userEvent.click(await screen.findByRole('option', { name: /Plan grades/ }))
  await userEvent.type(input, 'for @MAT')
  await userEvent.keyboard('{Enter}')

  await userEvent.type(input, '{Enter}')
  await waitFor(() => expect(srv.sent).toHaveLength(1))
  expect(srv.sent[0]?.body).toMatchObject({
    text: '/Record grades from @Syllabus.pdf then /Plan grades for @MAT188H1 ',
    references: [
      { kind: 'skill', id: 'record-grades', label: 'Record grades' },
      { kind: 'file', id: 'f1', label: 'Syllabus.pdf' },
      { kind: 'skill', id: 'grade-planning', label: 'Plan grades' },
      { kind: 'course', id: 'c2', label: 'MAT188H1' },
    ],
  })
})

const syllabus = { id: 'f1', course_id: 'c2', display_name: 'Syllabus.pdf' } as ItemOut

/** What the server remembers as UI state, as far as these tests read it back. */
function rememberUiState() {
  const saved = new Map<string, unknown>()
  server.use(
    http.put(`${API}/me/ui-state/:key`, async ({ params, request }) => {
      saved.set(String(params.key), ((await request.json()) as { value: unknown }).value)
      return HttpResponse.json({ ok: true })
    }),
    http.post(`${API}/me/ui-state\\:get`, async ({ request }) => {
      const { keys = [] } = (await request.json()) as { keys?: string[] }
      return HttpResponse.json({
        items: Object.fromEntries(keys.filter((k) => saved.has(k)).map((k) => [k, saved.get(k)])),
      })
    }),
  )
  return saved
}

const filePanel = () => <FilePanel item={syllabus} programId="p1" focusInput onClose={() => {}} />

test('asked about a file, the input starts with it and its question works in its term', async () => {
  let created: unknown = null
  server.use(
    http.post(`${API}/agent/sessions`, async ({ request }) => {
      created = await request.json()
      return HttpResponse.json(srv.detail.session)
    }),
  )
  renderWithRouter(filePanel())
  const input = await messageInput()
  expect(input).toHaveTextContent(/^Syllabus.pdf\s*$/)
  await userEvent.type(input, 'What is due?{Enter}')
  await waitFor(() => expect(srv.sent).toHaveLength(1))
  expect(srv.sent[0]?.body).toMatchObject({
    text: '@Syllabus.pdf What is due?',
    references: [{ kind: 'file', id: 'f1', label: 'Syllabus.pdf' }],
  })
  expect(created).toMatchObject({ scope: { program_id: 'p1', term_id: 't2' } })
})

test('a question from the find field carries the file and works in its term', async () => {
  let created: unknown = null
  server.use(
    http.post(`${API}/agent/sessions`, async ({ request }) => {
      created = await request.json()
      return HttpResponse.json(srv.detail.session)
    }),
    // Asked before the courses are read: the term is still the file's course's.
    http.get(`${API}/programs/:programId/courses`, async () => {
      await delay(50)
      return HttpResponse.json({ items: defaultWorld().courses, total: 2, next_cursor: null })
    }),
  )
  renderWithRouter(
    <FilePanel
      item={syllabus}
      programId="p1"
      focusInput
      question={{ text: 'What is due?', key: 1 }}
      onClose={() => {}}
    />,
  )
  await waitFor(() => expect(srv.sent).toHaveLength(1))
  expect(srv.sent[0]?.body).toMatchObject({
    text: 'What is due?',
    references: [{ kind: 'file', id: 'f1', label: 'Syllabus.pdf' }],
  })
  expect(created).toMatchObject({ scope: { program_id: 'p1', term_id: 't2' } })
})

test('a starting point asks about the file and empties the input only if nothing was added', async () => {
  srv.reply = () => sse([])
  const view = renderWithRouter(filePanel())
  await messageInput()
  await userEvent.click(screen.getByRole('button', { name: 'Summarize' }))
  await waitFor(() => expect(srv.sent).toHaveLength(1))
  expect(srv.sent[0]?.body).toMatchObject({
    text: 'Summarize the key points of this file.',
    references: [{ kind: 'file', id: 'f1', label: 'Syllabus.pdf' }],
  })
  await waitFor(async () => expect((await messageInput()).textContent).toBe(''))
  view.unmount()

  // What the user wrote stays for them to send.
  panel.reset()
  renderWithRouter(
    <FilePanel item={{ ...syllabus, id: 'f2' }} programId="p1" focusInput onClose={() => {}} />,
  )
  const input = await messageInput()
  await userEvent.type(input, 'and the labs')
  await userEvent.click(screen.getByRole('button', { name: 'Practice questions' }))
  await waitFor(() => expect(srv.sent).toHaveLength(2))
  expect(input).toHaveTextContent(/^Syllabus.pdf\s*and the labs$/)
})

test('opened again, even after a reload, the panel shows the conversation started there', async () => {
  const saved = rememberUiState()
  srv.reply = () => {
    srv.detail.messages = [
      msg('u1', 'user', [{ type: 'text', text: 'What is due? @Syllabus.pdf' }]),
      msg('a1', 'assistant', [{ type: 'text', text: 'Three points.' }]),
    ]
    return sse([])
  }
  const view = renderWithRouter(filePanel())
  await userEvent.type(await messageInput(), 'What is due?{Enter}')
  expect(await screen.findByText('Three points.')).toBeInTheDocument()
  await waitFor(() => expect(saved.get('assistant.file_session.f1')).toBe('s1'))
  view.unmount()

  panel.reset()
  renderWithRouter(filePanel())
  expect(await screen.findByText('Three points.')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'New conversation' }))
  expect(await messageInput()).toHaveTextContent(/^Syllabus.pdf\s*$/)
  expect(screen.queryByText('Three points.')).not.toBeInTheDocument()
  await waitFor(() => expect(saved.get('assistant.file_session.f1')).toBeNull())
})

test('a conversation deleted from the history leaves a new one beside the file', async () => {
  const saved = rememberUiState()
  saved.set('assistant.file_session.f1', 'gone')
  server.use(
    http.get(`${API}/agent/sessions/gone`, () =>
      HttpResponse.json({ error: { code: 'common.not_found' } }, { status: 404 }),
    ),
  )
  renderWithRouter(filePanel())
  expect(await messageInput()).toHaveTextContent(/^Syllabus.pdf\s*$/)
})

test('a question from the find field goes to the conversation the server names, not by a kept copy', async () => {
  // Kept from the last visit: no conversation beside the file. One was started on another device
  // since; the server's answer about it is slow.
  const kept = createStore('semestra-kept-queries', 'queries')
  await set('owner', signedIn.id, kept)
  const items = {}
  await set(
    'value-ui-state',
    { buster: SEMESTRA_VERSION, at: Date.now(), value: { prefixes: ['assistant.'], items } },
    kept,
  )
  let answer = () => {}
  const answered = new Promise<void>((resolve) => (answer = resolve))
  let asked = false
  let created = false
  server.use(
    http.post(`${API}/me/ui-state\\:get`, async () => {
      asked = true
      await answered
      return HttpResponse.json({ items: { 'assistant.file_session.f1': 's1' } })
    }),
    http.post(`${API}/agent/sessions`, () => {
      created = true
      return HttpResponse.json(srv.detail.session)
    }),
  )
  srv.reply = () => sse([])
  const queryClient = newQueryClient()
  installKeptQueries(queryClient, [])
  await loadKeptQueries()
  void prefetchUiPrefs(queryClient, ['assistant.'])
  renderWithRouter(
    <FilePanel
      item={syllabus}
      programId="p1"
      focusInput={false}
      question={{ text: 'What is due?', key: 1 }}
      onClose={() => {}}
    />,
    queryClient,
  )
  await waitFor(() => expect(asked).toBe(true))
  await whenIdle()
  answer()

  await waitFor(() => expect(srv.sent).toHaveLength(1))
  expect(srv.sent[0]?.body).toMatchObject({ text: 'What is due?' })
  expect(created).toBe(false)
  await forgetKeptQueries()
})

test('Chinese punctuation opens the menus, and @ works right after Chinese text', async () => {
  srv.reply = () => sse([])
  renderConversation({ program_id: 'p1', term_id: null })
  const input = await messageInput()
  // Input methods type `、` for `/` in their Chinese punctuation mode.
  await userEvent.type(input, '、gr')
  expect(await screen.findByRole('option', { name: /Record grades/ })).toBeInTheDocument()
  await userEvent.keyboard('{Enter}')
  await userEvent.type(input, '这门课@MAT')
  await userEvent.keyboard('{Enter}')
  expect(input.querySelector('[data-chip=course]')).toHaveTextContent('MAT188H1')
  await userEvent.type(input, '和＠Win')
  await userEvent.keyboard('{Enter}')
  expect(input.querySelector('[data-chip=term]')).toHaveTextContent('Winter 2026')
})

test('pasted mentions from elsewhere stay text, and a pasted /compact becomes text', async () => {
  renderConversation({ program_id: 'p1', term_id: null })
  const input = await messageInput()
  await userEvent.click(input)
  const html =
    '<p>ask <span data-type="mention" data-id="42" data-label="Ann">@Ann</span> about ' +
    '<span data-type="mention" data-id="command:compact" data-label="Compact" ' +
    'data-mention-suggestion-char="/">/Compact</span> in ' +
    '<span data-type="mention" data-id="course:c2" data-label="MAT188H1" ' +
    'data-mention-suggestion-char="@">@MAT188H1</span></p>'
  const paste = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(paste, 'clipboardData', {
    value: {
      files: [],
      types: ['text/html'],
      getData: (t: string) => (t === 'text/html' ? html : ''),
    },
  })
  input.dispatchEvent(paste)
  await waitFor(() => expect(input).toHaveTextContent('ask @Ann about /Compact in MAT188H1'))
  expect(
    [...input.querySelectorAll('[data-chip]')].map((c) => c.getAttribute('data-chip')),
  ).toEqual(['course'])
})

test('a model picked in the input answers this conversation', async () => {
  const patched: unknown[] = []
  let listed = 0
  server.use(
    http.get(`${API}/ai/providers`, () =>
      HttpResponse.json({
        items: [
          {
            id: 'pv1',
            kind: 'anthropic',
            display_name: 'Anthropic',
            base_url: null,
            key_hint: null,
            capabilities: ['chat', 'tools'],
            enabled: true,
          },
        ],
      }),
    ),
    http.get(`${API}/ai/providers/pv1/models`, () => {
      listed += 1
      return HttpResponse.json({
        items: [
          { id: 'm', display_name: 'Sonnet' },
          { id: 'h', display_name: 'Haiku' },
          { id: 'e', display_name: 'Embedder', kind: 'embedding' },
        ],
        manual_entry: false,
      })
    }),
    http.patch(`${API}/agent/sessions/s1`, async ({ request }) => {
      const body = (await request.json()) as { model: AgentSessionOut['model'] }
      patched.push(body)
      srv.detail.session = session({ model: body.model })
      return HttpResponse.json(srv.detail.session)
    }),
  )
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  // The provider is asked for its models only when the picker is about to open.
  const picker = await screen.findByRole('combobox', { name: 'Model: m' })
  expect(listed).toBe(0)
  await userEvent.hover(picker)
  // The default is what the AI settings choose.
  await userEvent.click(await screen.findByRole('combobox', { name: 'Model: Sonnet' }))
  const haiku = await screen.findByRole('option', { name: 'Haiku' })
  // Only models that answer: an embedding model is not offered.
  expect(screen.queryByRole('option', { name: 'Embedder' })).not.toBeInTheDocument()
  await userEvent.click(haiku)
  await waitFor(() => expect(patched).toEqual([{ model: { provider_id: 'pv1', model: 'h' } }]))
  expect(await screen.findByRole('combobox', { name: 'Model: Haiku' })).toBeInTheDocument()

  await userEvent.click(screen.getByRole('combobox', { name: 'Model: Haiku' }))
  await userEvent.click(await screen.findByRole('option', { name: /^Default/ }))
  await waitFor(() => expect(patched).toHaveLength(2))
  expect(patched[1]).toEqual({ model: null })
})

test('a conversation whose model is gone says it answers with the default', async () => {
  server.use(
    http.get(`${API}/ai/providers`, () =>
      HttpResponse.json({
        items: [
          {
            id: 'pv1',
            kind: 'anthropic',
            display_name: 'Anthropic',
            base_url: null,
            key_hint: null,
            capabilities: ['chat', 'tools'],
            enabled: true,
          },
        ],
      }),
    ),
  )
  srv.detail.session = session({ model: { provider_id: 'removed', model: 'old-model' } })
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  expect(
    await screen.findByRole('combobox', {
      name: 'Model: m old-model is no longer available. This conversation now uses the default, m.',
    }),
  ).toBeInTheDocument()
})

test('the @ menu lists the current term and its courses first', async () => {
  const { courses } = defaultWorld()
  const lastTerm = course({ id: 'c0', code: 'AER101H1', title: 'Last term', term_ids: ['t1'] })
  server.use(
    http.get(`${API}/programs/p1/courses`, () =>
      HttpResponse.json({ items: [lastTerm, ...courses] }),
    ),
  )
  renderConversation({ program_id: 'p1', term_id: null })
  await userEvent.type(await messageInput(), '@')
  const listed = (await screen.findAllByRole('option')).map((o) => o.textContent)
  expect(listed.slice(0, 4)).toEqual([
    'APS105H1Computer Fundamentals',
    'MAT188H1Linear Algebra',
    'ESC180Y1Year-long design',
    'AER101H1Last term',
  ])
})

test('on a course page the assistant works in the course’s term', async () => {
  function Probe() {
    const scope = usePageScope({ kind: 'course', programId: 'p1', courseId: 'c3' })
    return <span>{scope?.term_id ?? 'program'}</span>
  }
  renderWithRouter(<Probe />)
  // The year-long course runs in both terms; the current one wins.
  expect(await screen.findByText('t2')).toBeInTheDocument()
})

test('editing a message sends the new text and drops what came after it', async () => {
  srv.detail.messages = [
    msg('u1', 'user', [{ type: 'text', text: 'What is due?' }]),
    msg('a1', 'assistant', [{ type: 'text', text: 'Lab 3 on Friday.' }]),
    msg('u2', 'user', [{ type: 'text', text: 'And next week?' }]),
    msg('a2', 'assistant', [{ type: 'text', text: 'Nothing.' }]),
  ]
  srv.reply = () => {
    srv.detail.messages = [
      msg('u1', 'user', [{ type: 'text', text: 'What is due this week?' }]),
      msg('a3', 'assistant', [{ type: 'text', text: 'Only Lab 3.' }]),
    ]
    return sse([
      ['message_start', { message_id: 'a3' }],
      ['text_delta', { message_id: 'a3', text: 'Only Lab 3.' }],
      [
        'message_end',
        { message_id: 'a3', stopped: false, input_tokens: null, output_tokens: null },
      ],
    ])
  }
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  await screen.findByText('Nothing.')
  const [first] = await screen.findAllByRole('button', { name: 'Edit' })
  await userEvent.click(first as HTMLElement)
  const editor = screen.getByRole('textbox', { name: 'Edit message' })
  expect(editor).toHaveTextContent(/^What is due\?$/)
  expect(editor).toHaveFocus()
  await userEvent.type(editor, '{Backspace} this week?{Enter}')

  expect(await screen.findByText('Only Lab 3.')).toBeInTheDocument()
  expect(srv.sent[0]).toEqual({
    path: '/agent/sessions/s1/messages/u1:edit',
    body: { text: 'What is due this week?', references: [] },
  })
  expect(screen.queryByText('And next week?')).not.toBeInTheDocument()
  expect(screen.queryByRole('textbox', { name: 'Edit message' })).not.toBeInTheDocument()
})

test('a sent message shows its skills and references as chips, and editing keeps them', async () => {
  srv.detail.messages = [
    msg('u1', 'user', [
      {
        type: 'skill',
        name: 'record-grades',
        title: { en: 'Record grades' },
        label: 'Record grades',
      },
      { type: 'text', text: '/Record grades Lab 3 of @MAT188H1 was 90' },
      { type: 'reference', kind: 'course', id: 'c2', label: 'MAT188H1' },
    ]),
    msg('a1', 'assistant', [{ type: 'text', text: 'Done.' }]),
  ]
  srv.reply = () => sse([])
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  await screen.findByText('Done.')
  const chips = document.querySelectorAll('[data-chip]')
  expect([...chips].map((c) => [c.getAttribute('data-chip'), c.textContent])).toEqual([
    ['skill', 'Record grades'],
    ['course', 'MAT188H1'],
  ])

  await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
  const editor = screen.getByRole('textbox', { name: 'Edit message' })
  expect(editor.querySelector('[data-chip=skill]')).toHaveTextContent('Record grades')
  expect(editor.querySelector('[data-chip=course]')).toHaveTextContent('MAT188H1')
  await userEvent.type(editor, '5{Enter}')
  await waitFor(() =>
    expect(srv.sent[0]?.body).toEqual({
      text: '/Record grades Lab 3 of @MAT188H1 was 905',
      references: [
        { kind: 'skill', id: 'record-grades', label: 'Record grades' },
        { kind: 'course', id: 'c2', label: 'MAT188H1' },
      ],
    }),
  )
})

test('an answer that paused after a loop can be continued', async () => {
  srv.detail.messages = [
    msg('u1', 'user', [{ type: 'text', text: 'Import every course' }]),
    msg('a1', 'assistant', [
      { type: 'text', text: 'Imported 12 of 20.' },
      { type: 'paused', reason: 'loop' },
    ]),
  ]
  let continued = false
  server.use(
    http.post(`${API}/agent/sessions/s1\\:continue`, () => {
      continued = true
      srv.detail.messages = [
        ...srv.detail.messages.slice(0, 1),
        msg('a1', 'assistant', [{ type: 'text', text: 'Imported 12 of 20.' }]),
        msg('a2', 'assistant', [{ type: 'text', text: 'All 20 imported.' }]),
      ]
      return sse([
        ['message_start', { message_id: 'a2' }],
        ['text_delta', { message_id: 'a2', text: 'All 20 imported.' }],
        [
          'message_end',
          { message_id: 'a2', stopped: false, input_tokens: null, output_tokens: null },
        ],
      ])
    }),
  )
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  expect(
    await screen.findByText('Sem paused: it kept repeating the same step.'),
  ).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
  expect(await screen.findByText('All 20 imported.')).toBeInTheDocument()
  expect(continued).toBe(true)
  expect(screen.queryByRole('button', { name: 'Continue' })).not.toBeInTheDocument()
})

test('an answer cut short by an error says why under it, and Retry answers in its place', async () => {
  srv.detail.messages = [
    msg('u1', 'user', [{ type: 'text', text: 'What is due?' }]),
    msg('a1', 'assistant', [
      { type: 'text', text: 'Three things are due by Friday,' },
      { type: 'interrupted', by: 'error', code: 'ai.provider_error', params: {} },
    ]),
  ]
  srv.detail.regenerable = 'a1'
  srv.reply = () => {
    srv.detail.messages = [
      msg('u1', 'user', [{ type: 'text', text: 'What is due?' }]),
      msg('a2', 'assistant', [{ type: 'text', text: 'Lab 3 and two quizzes.' }]),
    ]
    return sse([
      ['message_start', { message_id: 'a2' }],
      ['text_delta', { message_id: 'a2', text: 'Lab 3 and two quizzes.' }],
      [
        'message_end',
        { message_id: 'a2', stopped: false, input_tokens: null, output_tokens: null },
      ],
    ])
  }
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  expect(await screen.findByText('The AI provider returned an error.')).toBeInTheDocument()
  // One way to answer again: Retry, not Regenerate beside it.
  expect(screen.queryByRole('button', { name: 'Regenerate' })).not.toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByText('Lab 3 and two quizzes.')).toBeInTheDocument()
  expect(srv.sent.map((s) => s.path)).toEqual(['/agent/sessions/s1/messages/a1:regenerate'])
  expect(screen.queryByText('The AI provider returned an error.')).not.toBeInTheDocument()
})

test('an answer that changed data and then failed is retried by going on from there', async () => {
  srv.detail.messages = [
    msg('u1', 'user', [{ type: 'text', text: 'Add Lab 3' }]),
    msg('a1', 'assistant', [
      { type: 'interrupted', by: 'error', code: 'ai.provider_unreachable', params: {} },
    ]),
  ]
  srv.detail.regenerable = null
  let continued = false
  server.use(
    http.post(`${API}/agent/sessions/s1\\:continue`, () => {
      continued = true
      return sse([])
    }),
  )
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  expect(await screen.findByText("Couldn't connect to the AI provider.")).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(continued).toBe(true))
  expect(srv.sent).toEqual([])
})

test('a stopped answer ends with a mark that it was stopped', async () => {
  srv.detail.messages = [
    msg('u1', 'user', [{ type: 'text', text: 'Plan my week' }]),
    msg('a1', 'assistant', [
      { type: 'text', text: '| Day | Course |' },
      { type: 'interrupted', by: 'stop' },
    ]),
  ]
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  expect(await screen.findByText('Stopped')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
})

test('editing an earlier message says the replies after it will be replaced', async () => {
  srv.detail.messages = [
    msg('u1', 'user', [{ type: 'text', text: 'What is due?' }]),
    msg('a1', 'assistant', [{ type: 'text', text: 'Lab 3.' }]),
    msg('u2', 'user', [{ type: 'text', text: 'Thanks' }]),
  ]
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  await screen.findByText('Lab 3.')
  const [first, last] = screen.getAllByRole('button', { name: 'Edit' })
  await userEvent.click(first as HTMLElement)
  const note = 'Sending replaces everything after this message.'
  expect(screen.getByText(note)).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  await userEvent.click(last as HTMLElement)
  expect(screen.queryByText(note)).not.toBeInTheDocument()
})

function compactable() {
  srv.detail.messages = [
    msg('u1', 'user', [{ type: 'text', text: 'Plan my MAT137 review' }]),
    msg('a1', 'assistant', [{ type: 'text', text: 'Planned three weeks.' }]),
    msg('u2', 'user', [{ type: 'text', text: 'Move Wednesday' }]),
    msg('a2', 'assistant', [{ type: 'text', text: 'Moved it to Thursday.' }]),
  ]
  srv.detail.context = {
    used: 90_000,
    window: 128_000,
    parts: { instructions: 12_000, tools: 10_000, conversation: 28_000, reads: 40_000 },
  }
  srv.detail.compactable = true
  const sent: unknown[] = []
  server.use(
    http.post(`${API}/agent/sessions/s1\\:compact`, async ({ request }) => {
      sent.push(await request.json())
      srv.detail.compaction = { until: 'a1', summary: 'Three review weeks are planned.' }
      srv.detail.compactable = false
      return sse([
        ['compaction', { status: 'running', until: 'a1' }],
        ['compaction', { status: 'done', until: 'a1' }],
      ])
    }),
  )
  return sent
}

test('/compact keeps what the user names, and the summary shows under a divider', async () => {
  const sent = compactable()
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  const input = await messageInput()
  await userEvent.type(input, '/comp')
  await userEvent.click(await screen.findByRole('option', { name: /Compact conversation/ }))
  expect(input).toHaveTextContent(
    'Anything the summary must keep (optional). Press Enter to compact',
  )
  await userEvent.type(input, 'the study times{Enter}')
  await waitFor(() => expect(sent).toEqual([{ focus: 'the study times' }]))
  const divider = await screen.findByRole('button', { name: 'Compacted · View summary' })
  // Between the turns it covers and the ones kept as they are.
  const texts = ['Planned three weeks.', 'Compacted · View summary', 'Move Wednesday']
  const order = texts.map((t) => screen.getByText(t))
  for (let i = 1; i < order.length; i++) {
    const prev = order[i - 1] as Node
    expect(
      prev.compareDocumentPosition(order[i] as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  }
  await userEvent.click(divider)
  expect(await screen.findByText('Three review weeks are planned.')).toBeVisible()
})

test('the context ring shows how full the conversation is and compacts from there', async () => {
  const sent = compactable()
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  const input = await messageInput()
  await userEvent.hover(await screen.findByRole('button', { name: /70.3%/ }))
  expect(await screen.findByText('90k / 128k')).toBeInTheDocument()
  // What fills it, by kind, and what is left.
  expect(screen.getByText('Files and pages read').nextSibling).toHaveTextContent('40k')
  expect(screen.getByText('Free').nextSibling).toHaveTextContent('38k')
  expect(screen.queryByText('Attachments')).not.toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Compact conversation' }))
  // Compacting starts in the composer, as `/compact` does.
  expect(input).toHaveTextContent(
    'Anything the summary must keep (optional). Press Enter to compact',
  )
  await userEvent.type(input, 'deadlines{Enter}')
  await waitFor(() => expect(sent).toEqual([{ focus: 'deadlines' }]))
  // After it, only the last turn is left: nothing more to compact.
  await screen.findByRole('button', { name: 'Compacted · View summary' })
  await userEvent.type(input, '/comp')
  expect(screen.queryByRole('option', { name: /Compact conversation/ })).not.toBeInTheDocument()
})

test('while compacting, a divider runs below the turns being compacted', async () => {
  compactable()
  let finish: (() => void) | undefined
  srv.reply = () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const encode = (text: string) => controller.enqueue(new TextEncoder().encode(text))
        encode('event: message_start\ndata: {"message_id":"a3"}\n\n')
        encode('event: compaction\ndata: {"status":"running","until":"a1"}\n\n')
        finish = () => {
          srv.detail.messages = [
            ...srv.detail.messages,
            msg('u3', 'user', [{ type: 'text', text: 'And the labs?' }]),
            msg('a3', 'assistant', [{ type: 'text', text: 'Here it is.' }]),
          ]
          encode('event: compaction\ndata: {"status":"done","until":"a1"}\n\n')
          encode('event: text_delta\ndata: {"message_id":"a3","text":"Here it is."}\n\n')
          encode(
            'event: message_end\ndata: {"message_id":"a3","stopped":false,"input_tokens":null,"output_tokens":null}\n\n',
          )
          controller.close()
        }
      },
    })
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
  }
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  await userEvent.type(await messageInput(), 'And the labs?{Enter}')
  const running = await screen.findByText('Compacting conversation…')
  const before = screen.getByText('Planned three weeks.')
  const after = screen.getByText('Move Wednesday')
  expect(before.compareDocumentPosition(running) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(running.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  finish?.()
  expect(await screen.findByText('Here it is.')).toBeInTheDocument()
  expect(screen.queryByText('Compacting conversation…')).not.toBeInTheDocument()
})

test('the editor closes as soon as the edit is sent, while the answer streams', async () => {
  srv.detail.messages = [
    msg('u1', 'user', [{ type: 'text', text: 'What is due?' }]),
    msg('a1', 'assistant', [{ type: 'text', text: 'Lab 3.' }]),
  ]
  let finish: (() => void) | undefined
  srv.reply = () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const encode = (text: string) => controller.enqueue(new TextEncoder().encode(text))
        encode('event: message_start\ndata: {"message_id":"a2"}\n\n')
        encode('event: text_delta\ndata: {"message_id":"a2","text":"Streaming"}\n\n')
        finish = () => {
          encode(
            'event: message_end\ndata: {"message_id":"a2","stopped":false,"input_tokens":null,"output_tokens":null}\n\n',
          )
          controller.close()
        }
      },
    })
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
  }
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  await screen.findByText('Lab 3.')
  await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
  await userEvent.type(screen.getByRole('textbox', { name: 'Edit message' }), ' Now?{Enter}')
  expect(await screen.findByText('Streaming')).toBeInTheDocument()
  // Still answering, and the edited text already shows as a bubble.
  expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument()
  expect(screen.queryByRole('textbox', { name: 'Edit message' })).not.toBeInTheDocument()
  expect(screen.getByText('What is due? Now?')).toBeInTheDocument()
  finish?.()
  expect(await screen.findByRole('button', { name: 'Send' })).toBeInTheDocument()
})

test('an edit replaces the skills and keeps attachments, and forgets later proposals', () => {
  const detail: AgentSessionDetail = {
    session: session(),
    messages: [
      msg('u1', 'user', [
        { type: 'skill', name: 'record-grades', title: { en: 'Record grades' } },
        { type: 'text', text: 'Lab 3' },
        { type: 'image_ref', attachment_id: 'f1', name: 'a.png' },
      ]),
      msg('a1', 'assistant', []),
    ],
    calls: [proposal()],
    attachments: [],
    generating: false,
  }
  const skill = { kind: 'skill', id: 'grade-planning', label: 'Plan grades' } as const
  const edited = withEditedMessage(detail, 'u1', '/Plan grades Lab 4', [skill])
  expect(edited.messages).toHaveLength(1)
  expect(edited.messages[0]?.content).toEqual([
    { type: 'skill', name: 'grade-planning', label: 'Plan grades' },
    { type: 'text', text: '/Plan grades Lab 4' },
    { type: 'image_ref', attachment_id: 'f1', name: 'a.png' },
  ])
  expect(edited.calls).toEqual([])
})

test('a suggestion about a course sends the course as a reference', async () => {
  server.use(
    http.get(`${API}/agent/suggestions`, () =>
      HttpResponse.json({
        items: [
          {
            key: 'grade_target:c2',
            code: 'grade_target',
            params: { course: 'MAT188H1' },
            course_id: 'c2',
            text: null,
          },
        ],
      }),
    ),
  )
  srv.detail.session = session({ scope: { program_id: 'p1', term_id: 't2' } })
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  await userEvent.click(
    await screen.findByRole('button', {
      name: 'What do I need on the rest of MAT188H1 to reach my target?',
    }),
  )
  await waitFor(() => expect(srv.sent).toHaveLength(1))
  expect(srv.sent[0]?.body).toMatchObject({
    text: 'What do I need on the rest of @MAT188H1 to reach my target?',
    references: [{ kind: 'course', id: 'c2', label: 'MAT188H1' }],
  })
})

test('stop asks the server to end the answer', async () => {
  let stopped = false
  server.use(
    http.post(`${API}/agent/sessions/s1\\:stop`, () => {
      stopped = true
      return HttpResponse.json({ stopped: true })
    }),
  )
  let finish: (() => void) | undefined
  srv.reply = () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const encode = (text: string) => controller.enqueue(new TextEncoder().encode(text))
        encode('event: message_start\ndata: {"message_id":"a1"}\n\n')
        encode('event: text_delta\ndata: {"message_id":"a1","text":"A long"}\n\n')
        finish = () => {
          encode(
            'event: message_end\ndata: {"message_id":"a1","stopped":true,"input_tokens":null,"output_tokens":null}\n\n',
          )
          controller.close()
        }
      },
    })
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
  }
  renderConversation()
  await userEvent.type(await messageInput(), 'Tell me{Enter}')
  expect(await screen.findByText('A long')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Stop' }))
  await waitFor(() => expect(stopped).toBe(true))
  finish?.()
  expect(await screen.findByRole('button', { name: 'Send' })).toBeInTheDocument()
})

test('history groups pinned first, then by day', () => {
  const now = new Date('2026-10-19T15:00:00')
  const groups = groupSessions(
    [
      session({ id: 'a', updated_at: '2026-10-19T09:00:00' }),
      session({ id: 'b', updated_at: '2026-10-18T09:00:00' }),
      session({ id: 'c', updated_at: '2026-10-15T09:00:00' }),
      session({ id: 'd', updated_at: '2026-09-01T09:00:00', pinned: true }),
      session({ id: 'e', updated_at: '2026-09-01T09:00:00' }),
    ],
    now,
  )
  expect(groups.map((g) => [g.id, g.items.map((s) => s.id)])).toEqual([
    ['pinned', ['d']],
    ['today', ['a']],
    ['yesterday', ['b']],
    ['week', ['c']],
    ['earlier', ['e']],
  ])
})

test('quick choices by feature all reach the server, whatever order its answers are in', async () => {
  const write = (name: string, module: string) => ({
    name,
    module,
    summary: name,
    effect: 'write',
    plugin_id: null,
    core: true,
    mcp: true,
    confirm: true,
  })
  let approved: string[] = []
  const answers: (() => void)[] = []
  server.use(
    http.get(`${API}/agent/tools`, () =>
      HttpResponse.json({
        items: [
          write('grading.assessment.update', 'grading'),
          write('layouts.card.add', 'layouts'),
          write('tasks.item.create', 'tasks'),
        ],
      }),
    ),
    http.get(`${API}/agent/preferences`, () =>
      HttpResponse.json({ auto_approve: approved, mcp_allow_destructive: false }),
    ),
    http.patch(`${API}/agent/preferences`, async ({ request }) => {
      approved = ((await request.json()) as { auto_approve: string[] }).auto_approve
      const answer = { auto_approve: approved, mcp_allow_destructive: false }
      await new Promise<void>((resolve) => answers.push(resolve))
      return HttpResponse.json(answer)
    }),
  )
  renderWithRouter(<ApprovalsSection />)
  await userEvent.click(await screen.findByRole('button', { name: 'By feature' }))
  const [first, second, third] = await screen.findAllByRole('switch')
  await userEvent.click(first!)
  await userEvent.click(second!)
  await waitFor(() => expect(answers).toHaveLength(1))
  answers[0]!()
  // The answer to the first click leaves the second one showing.
  await waitFor(() => expect(answers).toHaveLength(2))
  expect(second).toBeChecked()
  await userEvent.click(third!)
  answers[1]!()
  await waitFor(() => expect(answers).toHaveLength(3))
  answers[2]!()
  await waitFor(() => expect(approved).toHaveLength(3))
  for (const one of [first, second, third]) expect(one).toBeChecked()
})

test('Sem changes ask every time, by feature or all auto-approved', async () => {
  const tool = (name: string, effect: string, module = 'grading', confirm = effect !== 'read') => ({
    name,
    module,
    summary: name,
    effect,
    plugin_id: null,
    core: true,
    mcp: true,
    confirm,
  })
  let approved: string[] = []
  const patches: unknown[] = []
  server.use(
    http.get(`${API}/agent/tools`, () =>
      HttpResponse.json({
        items: [
          tool('grading.assessment.list', 'read'),
          tool('grading.assessment.update', 'write'),
          tool('grading.assessment.create', 'write'),
          tool('grading.assessment.delete', 'destructive'),
          tool('layouts.card.add', 'write', 'layouts'),
          // Memory tools run without a card: nothing to approve.
          tool('agent.memory.remember', 'write', 'agent', false),
        ],
      }),
    ),
    http.get(`${API}/agent/preferences`, () =>
      HttpResponse.json({ auto_approve: approved, mcp_allow_destructive: false }),
    ),
    http.patch(`${API}/agent/preferences`, async ({ request }) => {
      const body = (await request.json()) as { auto_approve: string[] }
      patches.push(body)
      approved = body.auto_approve
      return HttpResponse.json({ auto_approve: approved, mcp_allow_destructive: false })
    }),
  )
  renderWithRouter(<ApprovalsSection />)
  const segment = (name: string) => screen.getByRole('button', { name })
  expect(await screen.findByRole('button', { name: 'Ask' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.queryByRole('table')).not.toBeInTheDocument()

  // By feature: a table of features; a backend module without a frontend module is still named.
  await userEvent.click(segment('By feature'))
  const table = await screen.findByRole('table', { name: 'Auto-approval by feature' })
  expect(within(table).getByText('Pages and cards')).toBeInTheDocument()
  await userEvent.click(
    within(table).getByRole('switch', { name: 'Auto-approve modifications in Pages and cards' }),
  )
  await waitFor(() => expect(patches).toEqual([{ auto_approve: ['layouts.card.add'] }]))

  // Single actions are set in a dialog from the row's menu.
  const grades = within(table).getByRole('row', { name: /Grades/ })
  await userEvent.click(within(grades).getByRole('button', { name: 'More actions' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Choose actions…' }))
  const dialog = await screen.findByRole('dialog', { name: 'Grades: auto-approved actions' })
  await userEvent.click(within(dialog).getByRole('switch', { name: 'Update an assessment' }))
  await waitFor(() =>
    expect(patches.at(-1)).toEqual({
      auto_approve: ['grading.assessment.update', 'layouts.card.add'],
    }),
  )
  expect(await within(table).findByText('1 of 2 auto-approved')).toBeInTheDocument()
  await userEvent.keyboard('{Escape}')

  // Auto-approving everything asks first; cancelling changes nothing.
  await userEvent.click(segment('Auto-approve'))
  let confirm = await screen.findByRole('alertdialog', {
    name: 'Auto-approve all 3 modifications?',
  })
  await userEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }))
  expect(patches).toHaveLength(2)
  // Closed for good first: while it fades out its own "Auto-approve" button is still there.
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
  await userEvent.click(segment('Auto-approve'))
  confirm = await screen.findByRole('alertdialog', { name: 'Auto-approve all 3 modifications?' })
  await userEvent.click(within(confirm).getByRole('button', { name: 'Auto-approve' }))
  await waitFor(() =>
    expect(patches.at(-1)).toEqual({
      auto_approve: ['grading.assessment.create', 'grading.assessment.update', 'layouts.card.add'],
    }),
  )
  await waitFor(() => expect(segment('Auto-approve')).toHaveAttribute('aria-pressed', 'true'))
  expect(screen.queryByRole('table')).not.toBeInTheDocument()

  // Going back needs no confirmation.
  await userEvent.click(segment('Ask'))
  await waitFor(() => expect(patches.at(-1)).toEqual({ auto_approve: [] }))
})

function reasoningStream() {
  let next: ((text: string) => void) | undefined
  let finish: (() => void) | undefined
  srv.reply = () => {
    srv.detail.messages = [
      msg('u1', 'user', [{ type: 'text', text: 'Is there a final?' }]),
      msg('a1', 'assistant', [
        { type: 'reasoning', text: 'Checking the syllabus.' },
        { type: 'text', text: 'Yes, worth 40%. It is on Dec 12.' },
        { type: 'timing', thinking_ms: 1200 },
      ]),
    ]
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const encode = (name: string, data: unknown) =>
          controller.enqueue(
            new TextEncoder().encode(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`),
          )
        encode('message_start', { message_id: 'a1' })
        encode('reasoning_delta', { message_id: 'a1', text: 'Checking the syllabus.' })
        next = (text) => encode('text_delta', { message_id: 'a1', text })
        finish = () => {
          encode('message_end', {
            message_id: 'a1',
            stopped: false,
            input_tokens: null,
            output_tokens: null,
          })
          controller.close()
        }
      },
    })
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
  }
  return { answer: (text: string) => next?.(text), finish: () => finish?.() }
}

test('the thinking block is open while the model thinks and folds once it answers', async () => {
  const turn = reasoningStream()
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  await userEvent.type(await messageInput(), 'Is there a final?{Enter}')
  const trigger = await screen.findByRole('button', { name: /Thinking/ })
  expect(trigger).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByText('Checking the syllabus.')).toBeVisible()

  turn.answer('Yes, worth 40%.')
  expect(await screen.findByText('Yes, worth 40%.')).toBeInTheDocument()
  const folded = screen.getByRole('button', { name: /Thought for/ })
  expect(folded).toHaveAttribute('aria-expanded', 'false')

  // Opened by hand, it stays open.
  await userEvent.click(folded)
  expect(folded).toHaveAttribute('aria-expanded', 'true')
  turn.answer(' It is on Dec 12.')
  turn.finish()
  expect(await screen.findByRole('button', { name: 'Send' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /Thought for/ })).toHaveAttribute(
    'aria-expanded',
    'true',
  )
})

test('with thinking text turned off, the block keeps only the steps and the time', async () => {
  assistantSettings = { show_reasoning: false }
  srv.detail.messages = [
    msg('u1', 'user', [{ type: 'text', text: 'Is there a final?' }]),
    msg('a1', 'assistant', [
      { type: 'reasoning', text: 'Checking the syllabus.' },
      { type: 'text', text: 'Yes, worth 40%.' },
      { type: 'timing', thinking_ms: 4200 },
    ]),
  ]
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  expect(await screen.findByText('Yes, worth 40%.')).toBeInTheDocument()
  expect(await screen.findByText('Thought for 4s')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /Thought for/ })).not.toBeInTheDocument()
  expect(screen.queryByText('Checking the syllabus.')).not.toBeInTheDocument()
})

test('code is highlighted under a header with its language and a copy button', async () => {
  srv.detail.messages = [
    msg('u1', 'user', [{ type: 'text', text: 'Hello world in C++?' }]),
    msg('a1', 'assistant', [{ type: 'text', text: '```c++\nint main() { return 0; }\n```' }]),
  ]
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  const title = await screen.findByText('c++')
  const block = title.closest('[data-streamdown=code-block]') as HTMLElement
  expect(within(block).getByRole('button', { name: /copy/i })).toBeInTheDocument()
  await waitFor(() => expect(block.querySelector('[style*="--sdm-c"]')).not.toBeNull())
})

test('messages do not pin themselves to the top: the transcript follows the newest one', async () => {
  srv.detail.messages = [
    msg('u1', 'user', [{ type: 'text', text: 'What is due?' }]),
    msg('a1', 'assistant', [{ type: 'text', text: 'Lab 3.' }]),
  ]
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  await screen.findByText('Lab 3.')
  // Scroll anchors moved the view whenever a sent message got its stored id (round 5, #13).
  expect(document.querySelector('[data-scroll-anchor=true]')).toBeNull()
})

test('on the page, attaching a file to a new conversation keeps the text being typed', async () => {
  server.use(
    http.post(`${API}/agent/attachments`, () =>
      HttpResponse.json({
        id: 'f1',
        session_id: 's1',
        kind: 'file',
        name: 'notes.txt',
        mime: 'text/plain',
        size: 5,
        created_at: NOW,
      }),
    ),
  )
  const root = createRootRoute({ component: Outlet })
  function Page() {
    const { sessionId } = page.useParams()
    const navigate = useNavigate()
    return (
      <AssistantPage
        programId="p1"
        sessionId={sessionId ?? null}
        onNavigate={(id, options) =>
          void navigate({
            to: '/p/$programId/assistant/{-$sessionId}',
            params: { programId: 'p1', sessionId: id ?? undefined },
            replace: options?.replace,
          })
        }
        onRoutines={() => {}}
      />
    )
  }
  const page = createRoute({
    getParentRoute: () => root,
    path: '/p/$programId/assistant/{-$sessionId}',
    component: Page,
  })
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory({ initialEntries: ['/p/p1/assistant'] }),
  })
  render(
    <QueryClientProvider client={newQueryClient()}>
      <SidebarProvider>
        <RouterProvider router={router} />
      </SidebarProvider>
    </QueryClientProvider>,
  )
  const input = await messageInput()
  await userEvent.type(input, 'Look at this')
  fireEvent.change(document.querySelector('input[type=file]') as HTMLInputElement, {
    target: { files: [new File(['notes'], 'notes.txt', { type: 'text/plain' })] },
  })
  await waitFor(() => expect(router.state.location.pathname).toBe('/p/p1/assistant/s1'))
  expect(await screen.findByText('notes.txt')).toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveTextContent(/^Look at this$/)
})

/** The full page, wide enough for its column of conversations. */
function renderAssistantPage(sessionId: string | null = null) {
  const root = createRootRoute({ component: Outlet })
  const page = createRoute({
    getParentRoute: () => root,
    path: '/p/$programId/assistant/{-$sessionId}',
    component: () => (
      <AssistantPage
        programId="p1"
        sessionId={sessionId}
        onNavigate={() => {}}
        onRoutines={() => {}}
      />
    ),
  })
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory({
      initialEntries: [sessionId ? `/p/p1/assistant/${sessionId}` : '/p/p1/assistant'],
    }),
  })
  render(
    <QueryClientProvider client={newQueryClient()}>
      <SidebarProvider>
        <RouterProvider router={router} />
      </SidebarProvider>
    </QueryClientProvider>,
  )
}

test('on the page, a routine run’s conversation belongs to the routines, not the conversations', async () => {
  srv.detail.session = session({
    title: 'Morning plan',
    routine: { routine_id: 'r1', scheduled_for: NOW, day: '2026-01-15', unread: false },
  })
  // The list holds the user's own conversations only.
  server.use(
    http.get(`${API}/agent/sessions`, () =>
      HttpResponse.json({ items: [session({ id: 's2', title: 'Lab questions' })] }),
    ),
  )
  renderAssistantPage('s1')
  expect(await screen.findByRole('button', { name: 'Lab questions' })).toBeInTheDocument()
  expect(await screen.findByRole('heading', { name: 'Morning plan · Jan 15' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Routines' })).toHaveAttribute('aria-current', 'page')
})

test('a routine run’s conversation offers neither pin nor archive', async () => {
  // It is opened from its routine, not from the list: pinning or archiving would show nowhere.
  const user = userEvent.setup()
  srv.detail.session = session({
    title: 'Morning plan',
    routine: { routine_id: 'r1', scheduled_for: NOW, day: '2026-01-15', unread: false },
  })
  server.use(http.get(`${API}/agent/sessions`, () => HttpResponse.json({ items: [] })))
  renderAssistantPage('s1')
  await user.click(await screen.findByRole('button', { name: 'Actions for Morning plan · Jan 15' }))
  expect(await screen.findByRole('menuitem', { name: 'Rename' })).toBeInTheDocument()
  expect(screen.queryByRole('menuitem', { name: 'Pin' })).toBeNull()
  expect(screen.queryByRole('menuitem', { name: 'Archive' })).toBeNull()
})

/** Conversations kept by the fake server, archived or not; PATCH moves them. */
function archiveServer(items: AgentSessionOut[]) {
  const sessions = new Map(items.map((s) => [s.id, s]))
  const lists: URLSearchParams[] = []
  const patches: { id: string; body: Record<string, unknown> }[] = []
  server.use(
    http.get(`${API}/agent/sessions`, ({ request }) => {
      const params = new URL(request.url).searchParams
      lists.push(params)
      const archived = params.get('archived') === 'true'
      return HttpResponse.json({
        items: [...sessions.values()].filter((s) => !!s.archived_at === archived),
      })
    }),
    http.patch(`${API}/agent/sessions/:id`, async ({ params, request }) => {
      const id = String(params.id)
      const body = (await request.json()) as Record<string, unknown>
      patches.push({ id, body })
      const updated = { ...sessions.get(id)!, archived_at: body.archived ? NOW : null }
      sessions.set(id, updated)
      return HttpResponse.json(updated)
    }),
  )
  return { lists, patches }
}

/** The page's column of conversations, or of the archived ones. */
async function conversations(name = 'History') {
  return within(await screen.findByRole('navigation', { name }))
}

test('a conversation archived from its menu leaves the list and is found under Archived', async () => {
  const user = userEvent.setup()
  const fake = archiveServer([
    session({ id: 's2', title: 'Lab questions' }),
    session({ id: 's3', title: 'Essay outline' }),
  ])
  renderAssistantPage()
  const list = await conversations()
  await user.click(await list.findByRole('button', { name: 'Actions for Lab questions' }))
  await user.click(await screen.findByRole('menuitem', { name: 'Archive' }))
  await waitFor(() => expect(list.queryByRole('button', { name: 'Lab questions' })).toBeNull())
  expect(fake.patches).toEqual([{ id: 's2', body: { archived: true } }])
  expect(list.getByRole('button', { name: 'Essay outline' })).toBeInTheDocument()

  await user.click(screen.getByRole('button', { name: 'Archived' }))
  const archived = await conversations('Archived')
  expect(await archived.findByRole('button', { name: 'Lab questions' })).toBeInTheDocument()
  expect(archived.queryByRole('button', { name: 'Essay outline' })).toBeNull()
  expect(fake.lists.some((params) => params.get('archived') === 'true')).toBe(true)

  // Archiving unpins and an archived conversation cannot be pinned: no pin here.
  await user.click(archived.getByRole('button', { name: 'Actions for Lab questions' }))
  const unarchive = await screen.findByRole('menuitem', { name: 'Unarchive' })
  expect(screen.queryByRole('menuitem', { name: 'Pin' })).toBeNull()
  await user.click(unarchive)
  expect(await archived.findByText('No archived conversations')).toBeInTheDocument()
  expect(fake.patches.at(-1)).toEqual({ id: 's2', body: { archived: false } })

  await user.click(screen.getByRole('button', { name: 'Back to conversations' }))
  expect(
    await (await conversations()).findByRole('button', { name: 'Lab questions' }),
  ).toBeInTheDocument()
})

test('the menu button of a conversation in the history list is not left hidden without hover', async () => {
  // It is revealed by hovering the row; on a phone there is no hover, and Unarchive is only in
  // it. jsdom applies no media queries, so what can be checked is that the rule is on the button.
  archiveServer([session({ id: 's2', title: 'Lab questions' })])
  renderWithRouter(<SessionList activeId={null} onSelect={() => {}} />)
  expect(await screen.findByRole('button', { name: 'Actions for Lab questions' })).toHaveClass(
    '[@media(hover:none)]:opacity-100',
  )
})

test('the menu button of a conversation in the page column is not left hidden without hover', async () => {
  // A touch tablet is wider than a phone and has no hover either; jsdom applies no media queries,
  // so what can be checked is the rule on the button (stacked with md, which hides it otherwise).
  archiveServer([session({ id: 's2', title: 'Lab questions' })])
  renderAssistantPage()
  const list = await conversations()
  expect(await list.findByRole('button', { name: 'Actions for Lab questions' })).toHaveClass(
    '[@media(hover:none)]:md:opacity-100',
  )
})

test('the open conversation says it is archived until it is unarchived', async () => {
  const user = userEvent.setup()
  srv.detail.session = session({ title: 'Lab questions' })
  archiveServer([session({ title: 'Lab questions' })])
  renderAssistantPage('s1')
  const heading = await screen.findByRole('heading', { name: 'Lab questions' })
  expect(within(heading).queryByText('Archived')).toBeNull()

  const list = await conversations()
  await user.click(await list.findByRole('button', { name: 'Actions for Lab questions' }))
  await user.click(await screen.findByRole('menuitem', { name: 'Archive' }))
  expect(await within(heading).findByText('Archived')).toBeInTheDocument()

  await user.click(screen.getByRole('button', { name: 'Archived' }))
  const archived = await conversations('Archived')
  await user.click(await archived.findByRole('button', { name: 'Actions for Lab questions' }))
  await user.click(await screen.findByRole('menuitem', { name: 'Unarchive' }))
  await waitFor(() => expect(within(heading).queryByText('Archived')).toBeNull())
})

test('files dropped in quick succession into a new conversation create it once', async () => {
  const creates: unknown[] = []
  let uploads = 0
  server.use(
    http.post(`${API}/agent/sessions`, async ({ request }) => {
      creates.push(await request.json())
      await new Promise((resolve) => setTimeout(resolve, 20))
      return HttpResponse.json(srv.detail.session)
    }),
    http.post(`${API}/agent/attachments`, () => {
      uploads += 1
      return HttpResponse.json({
        id: `f${uploads}`,
        session_id: 's1',
        kind: 'file',
        name: `notes${uploads}.txt`,
        mime: 'text/plain',
        size: 5,
        created_at: NOW,
      })
    }),
  )
  const view = renderConversation()
  await messageInput()
  const picker = document.querySelector('input[type=file]') as HTMLInputElement
  fireEvent.change(picker, {
    target: { files: [new File(['a'], 'a.txt', { type: 'text/plain' })] },
  })
  fireEvent.change(picker, {
    target: { files: [new File(['b'], 'b.txt', { type: 'text/plain' })] },
  })
  await waitFor(() => expect(uploads).toBe(2))
  expect(creates).toHaveLength(1)
  expect(creates[0]).toMatchObject({ client_key: expect.any(String) })
  expect(view.created()).toBe('s1')
})

/** Each file attached is stored under the next id: `f1`, `f2`. */
function storeAttachments() {
  let count = 0
  server.use(
    http.post(`${API}/agent/attachments`, () => {
      count += 1
      return HttpResponse.json({
        id: `f${count}`,
        session_id: 's1',
        kind: 'file',
        name: `file ${count}`,
        mime: 'text/plain',
        size: 5,
        created_at: NOW,
      })
    }),
  )
}

async function attach(name: string) {
  await messageInput()
  const picker = document.querySelector('input[type=file]') as HTMLInputElement
  fireEvent.change(picker, { target: { files: [new File(['a'], name, { type: 'text/plain' })] } })
  await screen.findByText(name)
  await waitFor(() => expect(screen.queryByRole('status', { name: 'Loading' })).toBeNull())
}

/** An existing conversation, with a button that leaves it and comes back. */
function LeavableConversation() {
  const [left, setLeft] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setLeft(!left)}>
        {left ? 'Come back' : 'Leave'}
      </button>
      {left ? null : (
        <Conversation sessionId="s1" pageScope={{ program_id: 'p1' }} onCreated={() => {}} />
      )}
    </>
  )
}

test('attachments leave the input with their message, and ones added during the answer stay', async () => {
  storeAttachments()
  let end: () => void = () => {}
  srv.reply = () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          const start = 'event: start\r\ndata: {"after":null}\r\n\r\n'
          controller.enqueue(new TextEncoder().encode(start))
          end = () => controller.close()
        },
      }),
      { headers: { 'Content-Type': 'text/event-stream' } },
    )
  renderWithRouter(<LeavableConversation />)
  await attach('one.txt')
  await userEvent.type(await messageInput(), 'Read this{Enter}')
  await waitFor(() => expect(srv.sent[0]?.body.attachment_ids).toEqual(['f1']))
  expect(screen.queryByRole('button', { name: 'Remove one.txt' })).toBeNull()
  await attach('two.txt')
  // Coming back during the answer does not bring the sent one back either.
  await userEvent.click(screen.getByRole('button', { name: 'Leave' }))
  await userEvent.click(screen.getByRole('button', { name: 'Come back' }))
  expect(await screen.findByRole('button', { name: 'Remove two.txt' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Remove one.txt' })).toBeNull()
  await act(async () => end())
  await waitFor(() => expect(screen.queryByText('Thinking…')).toBeNull())
  expect(screen.getByRole('button', { name: 'Remove two.txt' })).toBeInTheDocument()
})

test('a message that could not be sent comes back with its files, before what came since', async () => {
  storeAttachments()
  let refuse: () => void = () => {}
  const held = new Promise<void>((resolve) => (refuse = resolve))
  server.use(
    http.post(`${API}/agent/sessions/s1/messages`, async () => {
      await held
      return HttpResponse.json(
        { error: { code: 'common.internal', params: {}, request_id: 'r' } },
        { status: 500 },
      )
    }),
  )
  renderWithRouter(<LeavableConversation />)
  await attach('one.txt')
  await userEvent.type(await messageInput(), 'Read this{Enter}')
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove one.txt' })).toBeNull())
  // Left and come back to: another component shows the conversation when the answer comes.
  await userEvent.click(screen.getByRole('button', { name: 'Leave' }))
  await userEvent.click(screen.getByRole('button', { name: 'Come back' }))
  const input = await messageInput()
  await userEvent.type(input, 'Next')
  refuse()
  expect(await screen.findByRole('button', { name: 'Remove one.txt' })).toBeInTheDocument()
  await waitFor(() =>
    expect([...input.querySelectorAll('p')].map((p) => p.textContent)).toEqual([
      'Read this',
      'Next',
    ]),
  )
})

test('a message that could not be sent after its conversation was left waits there', async () => {
  storeAttachments()
  let refuse: () => void = () => {}
  const held = new Promise<void>((resolve) => (refuse = resolve))
  server.use(
    http.post(`${API}/agent/sessions/s1/messages`, async () => {
      await held
      return HttpResponse.json(
        { error: { code: 'common.internal', params: {}, request_id: 'r' } },
        { status: 500 },
      )
    }),
  )
  renderWithRouter(<LeavableConversation />)
  await attach('one.txt')
  await userEvent.type(await messageInput(), 'Read this{Enter}')
  await userEvent.click(screen.getByRole('button', { name: 'Leave' }))
  refuse()
  await waitFor(() => expect(conversationDrafts.get('s1').attachments).toHaveLength(1))
  await userEvent.click(screen.getByRole('button', { name: 'Come back' }))
  expect(await messageInput()).toHaveTextContent('Read this')
  expect(screen.getByRole('button', { name: 'Remove one.txt' })).toBeInTheDocument()
})

test('files over the limit are left out, and it says so', async () => {
  let uploads = 0
  server.use(
    http.post(`${API}/agent/attachments`, () => {
      uploads += 1
      return HttpResponse.json({
        id: `f${uploads}`,
        session_id: 's1',
        kind: 'file',
        name: 'notes.txt',
        mime: 'text/plain',
        size: 5,
        created_at: NOW,
      })
    }),
  )
  renderWithRouter(
    <>
      <Host pageScope={{ program_id: 'p1', term_id: 't2' }} onCreated={() => {}} />
      <Toaster />
    </>,
  )
  await messageInput()
  fireEvent.change(document.querySelector('input[type=file]') as HTMLInputElement, {
    target: {
      files: Array.from(
        { length: 11 },
        (_, i) => new File(['a'], `n${i}.txt`, { type: 'text/plain' }),
      ),
    },
  })
  expect(
    await screen.findByText("You can attach at most 10 files. The rest weren't added."),
  ).toBeInTheDocument()
  await waitFor(() => expect(uploads).toBe(10))
})

test('a message that comes back before the input can be typed in is there, and stays once typed in', async () => {
  // Its effect runs after the conversation's first render: the first time the conversation is
  // still loading, the second time the input is a stand-in.
  function GivesBack({ text }: { text: string }) {
    useEffect(() => conversationDrafts.giveBack('s1', { doc: promptDoc(text) }), [text])
    return null
  }
  function Visits() {
    const [visit, setVisit] = useState(1)
    return (
      <>
        <button type="button" onClick={() => setVisit(2)}>
          Again
        </button>
        <Conversation
          key={visit}
          sessionId="s1"
          pageScope={{ program_id: 'p1' }}
          onCreated={() => {}}
        />
        <GivesBack text={`Question ${visit}`} />
      </>
    )
  }
  renderWithRouter(<Visits />)
  const first = await messageInput()
  await waitFor(() => expect(first).toHaveTextContent('Question 1'))
  await userEvent.click(screen.getByRole('button', { name: 'Again' }))
  await waitFor(async () => expect(await messageInput()).toHaveTextContent('Question 2'))
  const input = await messageInput()
  expect(input).not.toBe(first)
  await userEvent.type(input, '!')
  await waitFor(() => {
    const draft = JSON.stringify(conversationDrafts.get('s1').doc)
    expect(draft).toContain('!')
    expect(draft).toMatch(/Question 2.*Question 1/)
  })
})

/** The server refuses the message: no turn starts. */
const refuse = () =>
  HttpResponse.json(
    { error: { code: 'common.internal', params: {}, request_id: 'r' } },
    { status: 500 },
  )

test('a question from the palette that cannot be sent goes into the input', async () => {
  srv.reply = refuse
  renderWithRouter(
    <Host
      pageScope={{ program_id: 'p1', term_id: 't2' }}
      onCreated={() => {}}
      question={{ text: 'When is the lab due?', key: 1 }}
    />,
  )
  expect(await screen.findByText('Something went wrong. Try again.')).toBeInTheDocument()
  await waitFor(async () => expect((await messageInput()).textContent).toBe('When is the lab due?'))
})

test('a question about a file that cannot be sent comes back with the file', async () => {
  srv.reply = refuse
  renderWithRouter(
    <FilePanel
      item={syllabus}
      programId="p1"
      focusInput
      question={{ text: 'When is the lab due?', key: 1 }}
      onClose={() => {}}
    />,
  )
  expect(await screen.findByText('Something went wrong. Try again.')).toBeInTheDocument()
  const input = await messageInput()
  await waitFor(() => expect(input).toHaveTextContent(/^@?Syllabus.pdf\s*When is the lab due\?$/))
})

test('a question that cannot be sent comes before what was typed meanwhile', async () => {
  let answer: () => void = () => {}
  server.use(
    http.post(`${API}/agent/sessions/s1/messages`, async () => {
      await new Promise<void>((resolve) => {
        answer = resolve
      })
      return refuse()
    }),
  )
  renderWithRouter(
    <Host
      pageScope={{ program_id: 'p1', term_id: 't2' }}
      onCreated={() => {}}
      question={{ text: 'When is the lab due?', key: 1 }}
    />,
  )
  await screen.findByRole('button', { name: 'Stop' })
  const input = await messageInput()
  await userEvent.type(input, 'Something else')
  answer()
  expect(await screen.findByText('Something went wrong. Try again.')).toBeInTheDocument()
  await waitFor(() =>
    expect([...input.querySelectorAll('p')].map((p) => p.textContent)).toEqual([
      'When is the lab due?',
      'Something else',
    ]),
  )
})

test('an attachment of a sent message can be saved to a course of the term', async () => {
  const saved: { path: string; body: unknown }[] = []
  server.use(
    http.post(`${API}/agent/attachments/:id`, async ({ request }) => {
      saved.push({ path: new URL(request.url).pathname, body: await request.json() })
      return HttpResponse.json({ id: 'fi1', course_id: 'c2', display_name: 'notes.txt' })
    }),
  )
  srv.detail.session = session({ scope: { program_id: 'p1', term_id: 't2' } })
  srv.detail.messages = [
    msg('u1', 'user', [
      { type: 'text', text: 'Keep this' },
      { type: 'file_ref', attachment_id: 'f1', name: 'notes.txt' },
    ]),
  ]
  renderWithRouter(
    <Conversation sessionId="s1" pageScope={{ program_id: 'p1' }} onCreated={() => {}} />,
  )
  await userEvent.click(
    await screen.findByRole('button', { name: 'Save notes.txt to course files' }),
  )
  await userEvent.click(await screen.findByRole('menuitem', { name: 'MAT188H1' }))
  await waitFor(() => expect(saved).toHaveLength(1))
  expect(saved[0]).toEqual({ path: '/agent/attachments/f1:save', body: { course_id: 'c2' } })
})

test('an attachment saved before shows where it went and opens the saved file', async () => {
  server.use(
    http.get(`${API}/files/:id`, () =>
      HttpResponse.json({ id: 'fi1', course_id: 'c2', display_name: 'notes.txt', kind: 'file' }),
    ),
  )
  srv.detail.session = session({ scope: { program_id: 'p1', term_id: 't2' } })
  srv.detail.attachments = [
    {
      id: 'f1',
      session_id: 's1',
      kind: 'file',
      name: 'notes.txt',
      mime: 'text/plain',
      size: 5,
      created_at: NOW,
      file_item_id: 'fi1',
    },
  ]
  srv.detail.messages = [
    msg('u1', 'user', [{ type: 'file_ref', attachment_id: 'f1', name: 'notes.txt' }]),
  ]
  renderWithRouter(
    <Conversation sessionId="s1" pageScope={{ program_id: 'p1' }} onCreated={() => {}} />,
  )
  await userEvent.click(await screen.findByRole('button', { name: 'Saved to MAT188H1' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Open the saved file' }))
  expect(await screen.findByRole('dialog')).toBeInTheDocument()
})

test('what Sem remembered shows under the answer and can be undone', async () => {
  const row = (id: string, description: string) => ({
    id,
    name: id,
    type: 'user',
    description,
    body: '',
    source_session_id: null,
    created_at: NOW,
    updated_at: NOW,
  })
  let memories = [row('m1', 'Likes short bullet points'), row('m4', 'Goes by Leo, not Jinyuan')]
  const deleted: string[] = []
  const patched: unknown[] = []
  server.use(
    http.get(`${API}/agent/memories`, () => HttpResponse.json({ items: memories })),
    http.delete(`${API}/agent/memories/:id`, ({ params }) => {
      deleted.push(String(params.id))
      memories = memories.filter((memory) => memory.id !== params.id)
      return new HttpResponse(null, { status: 204 })
    }),
    http.patch(`${API}/agent/memories/:id`, async ({ request }) => {
      patched.push(await request.json())
      return HttpResponse.json(memories[1])
    }),
  )
  const step = (callId: string, memory: RememberedMemory | null) => ({
    callId,
    name: 'agent.memory.remember',
    args: {},
    status: 'done' as const,
    errorCode: null,
    proposal: null,
    memory,
    display: null,
    changed: true,
    write: false,
  })
  const previous = { name: 'm4', type: 'user' as const, description: 'Goes by Leo', body: '' }
  render(
    <QueryClientProvider client={newQueryClient()}>
      {/* m1 was edited in settings since: the current wording shows. m2 was deleted
          elsewhere: it is not offered for undo. m3 was forgotten before memories had names. */}
      <Remembered
        steps={[
          step('c1', { id: 'm1', description: 'Likes bullet points', action: 'remembered' }),
          step('c2', { id: 'm2', content: 'Gone' }),
          step('c3', null),
          step('c4', { id: 'm3', content: 'Works Fridays', action: 'forgot' }),
          step('c5', { id: 'm4', description: 'Goes by Leo', action: 'updated', previous }),
        ]}
      />
    </QueryClientProvider>,
  )
  expect(await screen.findByText('Remembered: Likes short bullet points')).toBeInTheDocument()
  expect(screen.queryByText('Remembered: Gone')).not.toBeInTheDocument()
  expect(screen.getByText('Forgot: Works Fridays')).toBeInTheDocument()
  expect(screen.getByText('Updated memory: Goes by Leo, not Jinyuan')).toBeInTheDocument()
  const [undoSaved, undoUpdated] = screen.getAllByRole('button', { name: 'Undo' })
  await userEvent.click(undoUpdated!)
  // Undoing an update puts back what it replaced; it does not delete the memory.
  await waitFor(() => expect(patched).toEqual([previous]))
  expect(deleted).toEqual([])
  await waitFor(() => expect(screen.queryByText(/^Updated memory:/)).not.toBeInTheDocument())
  await userEvent.click(undoSaved!)
  await waitFor(() => expect(deleted).toEqual(['m1']))
  await waitFor(() =>
    expect(screen.queryByText('Remembered: Likes short bullet points')).not.toBeInTheDocument(),
  )
  expect(screen.getByText('Forgot: Works Fridays')).toBeInTheDocument()
})

test('the memory page edits a memory and opens the memories it links to', async () => {
  const row = (id: string, description: string, body = '') => ({
    id,
    name: id,
    type: 'user',
    description,
    body,
    source_session_id: null,
    created_at: NOW,
    updated_at: NOW,
  })
  const memories = [
    row(
      'exchange-credits',
      'Exchange credits count at half weight',
      'See [[major]] and [[rules]].',
    ),
    row('major', 'Majors in ECE'),
  ]
  const patched: unknown[] = []
  server.use(
    http.get(`${API}/agent/memories`, () => HttpResponse.json({ items: memories, limit: 60 })),
    http.patch(`${API}/agent/memories/:id`, async ({ request }) => {
      patched.push(await request.json())
      return HttpResponse.json(memories[0])
    }),
  )
  renderWithRouter(<MemorySection />)
  await userEvent.click(
    await screen.findByRole('button', { name: /Exchange credits count at half weight/ }),
  )
  const dialog = await screen.findByRole('dialog', { name: 'Edit memory' })
  expect(within(dialog).getByLabelText('Summary')).toHaveValue(
    'Exchange credits count at half weight',
  )
  // A link to a memory that exists opens it; one to a missing name is only shown.
  expect(within(dialog).getByText('rules')).toBeInTheDocument()
  const name = within(dialog).getByLabelText('Name')
  await userEvent.clear(name)
  await userEvent.type(name, 'Bad Name')
  expect(within(dialog).getByText('Use lowercase letters, digits and hyphens only.')).toBeVisible()
  expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled()
  await userEvent.clear(name)
  await userEvent.type(name, 'exchange-rules')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Majors in ECE' }))
  // Switching asks before it drops the unsaved edit, then shows the linked memory.
  await userEvent.click(await screen.findByRole('button', { name: 'Discard' }))
  expect(within(dialog).getByLabelText('Summary')).toHaveValue('Majors in ECE')
  await userEvent.type(within(dialog).getByLabelText('Details'), 'Electrical, not computer.')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(patched).toEqual([{ body: 'Electrical, not computer.' }]))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
})

test('closing or leaving an edited memory asks before dropping the changes', async () => {
  const row = (id: string, description: string, body = '') => ({
    id,
    name: id,
    type: 'user',
    description,
    body,
    source_session_id: null,
    created_at: NOW,
    updated_at: NOW,
  })
  server.use(
    http.get(`${API}/agent/memories`, () =>
      HttpResponse.json({
        items: [row('credits', 'Credits', 'See [[major]].'), row('major', 'Majors in ECE')],
        limit: 60,
      }),
    ),
  )
  renderWithRouter(<MemorySection />)
  await userEvent.click(await screen.findByRole('button', { name: /^Credits/ }))
  const dialog = await screen.findByRole('dialog', { name: 'Edit memory' })
  const summary = within(dialog).getByLabelText('Summary')
  await userEvent.type(summary, ' count half')

  // Keeping on editing: the dialog and what was typed stay, from either way out.
  for (const way of ['Cancel', 'Majors in ECE']) {
    await userEvent.click(within(dialog).getByRole('button', { name: way }))
    const ask = await screen.findByRole('alertdialog', { name: 'Discard changes to this memory?' })
    await userEvent.click(within(ask).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(summary).toHaveValue('Credits count half')
  }

  await userEvent.keyboard('{Escape}')
  await userEvent.click(await screen.findByRole('button', { name: 'Discard' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
})

test('the sentence the model said and its steps show in order, not folded into groups', async () => {
  srv.detail.messages = [
    msg('u1', 'user', [{ type: 'text', text: 'When is Lab 3 due?' }]),
    msg('a1', 'assistant', [
      {
        type: 'text',
        text: 'Looking up **Lab 3** in lab_scores.csv.\n\nThen I will check the due date.',
      },
      { type: 'timing', thinking_ms: 2400 },
    ]),
    msg('t1', 'tool', []),
    msg('a2', 'assistant', [{ type: 'text', text: 'Lab 3 is due Friday.' }]),
  ]
  srv.detail.calls = [toolCall(), toolCall({ call_id: 'c2', position: 1 })]
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  expect(await screen.findByText('Lab 3 is due Friday.')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: /Thought for/ }))
  expect(screen.getByText('Lab 3', { selector: '[data-streamdown=strong]' })).toBeVisible()
  expect(screen.getByText('Then I will check the due date.')).toBeVisible()
  expect(screen.queryByRole('button', { name: /Looking up/ })).not.toBeInTheDocument()
})

test('the thinking block says how long, and leaves out how Sem found its tools', async () => {
  srv.detail.messages = [
    msg('u1', 'user', [{ type: 'text', text: 'When is Lab 3 due?' }]),
    msg('a1', 'assistant', [{ type: 'timing', thinking_ms: 2400 }]),
    msg('t1', 'tool', []),
    msg('a2', 'assistant', [{ type: 'text', text: 'Lab 3 is due Friday.' }]),
  ]
  srv.detail.calls = [
    toolCall({ capability: 'search_tools', args: { queries: ['find'] } }),
    toolCall({ call_id: 'c2', position: 1 }),
  ]
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Thought for 2s' }))
  expect(screen.getByText('Find an assessment')).toBeVisible()
  expect(screen.queryByText('Look for tools')).not.toBeInTheDocument()
})

test('a round whose only call waits on a card keeps the whole sentence the model said', async () => {
  srv.detail.messages = [
    msg('u1', 'user', [{ type: 'text', text: 'I got 18/20 on Lab 3' }]),
    msg('a1', 'assistant', [
      { type: 'text', text: 'Recording your **Lab_3** score.\n\nPlease confirm below.' },
    ]),
  ]
  srv.detail.calls = [proposal()]
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  await screen.findByLabelText('Update an assessment')
  await userEvent.click(screen.getByRole('button', { name: /Thought/ }))
  expect(screen.getByText('Lab_3', { selector: '[data-streamdown=strong]' })).toBeVisible()
  expect(screen.getByText('Please confirm below.')).toBeVisible()
})

test('a draft and its temporary choice survive a remount, and the panel takes them from the page', async () => {
  const root = createRootRoute({ component: Outlet })
  const page = createRoute({
    getParentRoute: () => root,
    path: '/p/$programId/assistant/{-$sessionId}',
    component: () => (
      <AssistantPage programId="p1" sessionId={null} onNavigate={() => {}} onRoutines={() => {}} />
    ),
  })
  const elsewhere = createRoute({ getParentRoute: () => root, path: '/p/$programId/today' })
  const router = createRouter({
    routeTree: root.addChildren([page, elsewhere]),
    history: createMemoryHistory({ initialEntries: ['/p/p1/assistant'] }),
  })
  render(
    <QueryClientProvider client={newQueryClient()}>
      <SidebarProvider>
        <RouterProvider router={router} />
      </SidebarProvider>
    </QueryClientProvider>,
  )
  await userEvent.click(await screen.findByRole('button', { name: 'Temporary chat' }))
  await userEvent.type(await messageInput(), 'half a thought')
  // The settings dialog (a new history entry) keeps the conversation and what is written.
  const input = await messageInput()
  await act(() => router.navigate({ href: '/p/p1/assistant?settings=account' }))
  expect(await messageInput()).toBe(input)
  // Another page and back: the same new conversation, with the text and the choice.
  await act(() => router.navigate({ href: '/p/p1/today' }))
  await act(() => router.navigate({ href: '/p/p1/assistant' }))
  expect(await messageInput()).toHaveTextContent('half a thought')
  expect(screen.getByRole('button', { name: 'Temporary chat' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )

  const navigate = vi.fn<(to: string) => void>()
  manifest.assistant?.open({ navigate, programId: 'p1' } as never, undefined)
  expect(panel.get()).toMatchObject({ open: true, sessionId: null })
  // No page outside the assistant before it: back to Today.
  expect(navigate).toHaveBeenCalledWith('/p/p1/today')
})

test('earlier items are reused while the last answer streams', () => {
  const detail: AgentSessionDetail = {
    session: session(),
    messages: [
      msg('u1', 'user', [{ type: 'text', text: 'Hi' }]),
      msg('a1', 'assistant', [{ type: 'text', text: 'Hello' }]),
      msg('u2', 'user', [{ type: 'text', text: 'More' }]),
      msg('a2', 'assistant', [{ type: 'text', text: 'Su' }]),
    ],
    calls: [],
    attachments: [],
    generating: true,
  }
  const before = buildItems(detail, true)
  const after = buildItems(
    applyEvent(detail, { event: 'text_delta', data: { message_id: 'a2', text: 're' } }),
    true,
  )
  expect(after.slice(0, 3)).toEqual(before.slice(0, 3))
  after.slice(0, 3).forEach((item, i) => expect(item).toBe(before[i]))
  expect(after[3]).not.toBe(before[3])
  expect(after[3]).toMatchObject({ answer: 'Sure' })
})

test('approving everything keeps a row left out of a group card', async () => {
  srv.detail.messages = [
    msg('u1', 'user', [{ type: 'text', text: 'Add my readings' }]),
    msg('a1', 'assistant', []),
  ]
  srv.detail.calls = [
    taskProposal('pr1', 'Read ch. 1'),
    taskProposal('pr2', 'Read ch. 2'),
    proposal({
      id: 'pr3',
      call_id: 'pr3',
      capability: 'tasks.list.create',
      args: { program_id: 'p1', name: 'Readings' },
      preview: { target: 'Readings', changes: [] },
    }),
  ]
  srv.reply = () => sse([])
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  const card = await screen.findByLabelText('Add a task · 2 items')
  await userEvent.click(
    within(card).getAllByRole('button', { name: 'Leave this one out' })[1] as HTMLElement,
  )
  await userEvent.click(within(card).getByRole('button', { name: 'Approve all (2)' }))
  await waitFor(() =>
    expect(srv.sent[0]).toMatchObject({
      body: {
        decisions: [
          { proposal_id: 'pr1', decision: 'approve' },
          { proposal_id: 'pr2', decision: 'reject' },
          { proposal_id: 'pr3', decision: 'approve' },
        ],
      },
    }),
  )
})

test('approving everything leaves the changes with conflicts for the user to see', async () => {
  const conflicting = (id: string) =>
    proposal({
      id,
      call_id: id,
      capability: 'imports.session.commit',
      preview: {
        changes: [],
        conflicts: [
          {
            key: 'i1',
            subject: 'Lab 3',
            kind: 'duplicate',
            shown: { before: { k: 'none' }, after: { k: 'none' } },
            keep: true,
          },
        ],
      },
    })
  srv.detail.messages = [
    msg('u1', 'user', [{ type: 'text', text: 'Add my readings' }]),
    msg('a1', 'assistant', []),
  ]
  srv.detail.calls = [
    taskProposal('pr1', 'Read ch. 1'),
    conflicting('pr2'),
    proposal({
      id: 'pr3',
      call_id: 'pr3',
      capability: 'tasks.list.create',
      args: { program_id: 'p1', name: 'Readings' },
      preview: { target: 'Readings', changes: [] },
    }),
  ]
  srv.reply = () => sse([])
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  const card = await screen.findByLabelText('Add a task')
  await userEvent.click(within(card).getByRole('button', { name: 'Approve all (2)' }))
  await waitFor(() => expect(srv.sent).toHaveLength(1))
  expect(srv.sent[0]?.body).toMatchObject({
    decisions: [
      { proposal_id: 'pr1', decision: 'approve' },
      { proposal_id: 'pr3', decision: 'approve' },
    ],
  })
  expect(srv.sent[0]?.body.decisions).toHaveLength(2)
  // The one with a choice to make comes next; nothing else waits to be approved with it.
  const next = await screen.findByLabelText('Apply an import')
  expect(within(next).queryByRole('button', { name: /Approve all/ })).not.toBeInTheDocument()
})

test('opening a routine run that is unread marks it read', async () => {
  const seen: string[] = []
  server.use(
    http.post(`${API}/agent/sessions/:id`, ({ params }) => {
      seen.push(String(params.id))
      return HttpResponse.json({ seen: true })
    }),
  )
  srv.detail.session = session({
    routine: { routine_id: 'r1', scheduled_for: NOW, day: '2026-01-15', unread: true },
  })
  srv.detail.messages = [msg('a1', 'assistant', [{ type: 'text', text: 'Three classes today.' }])]
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  expect(await screen.findByText('Three classes today.')).toBeInTheDocument()
  await waitFor(() => expect(seen).toEqual(['s1:seen']))
})

/** A turn's event stream the test writes to, one event at a time; `end()` closes it. */
function liveStream() {
  const encoder = new TextEncoder()
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c
    },
  })
  return {
    response: () =>
      new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }) as Response,
    push: ([name, data]: Wire) =>
      controller.enqueue(encoder.encode(`event: ${name}\r\ndata: ${JSON.stringify(data)}\r\n\r\n`)),
    end: () => controller.close(),
  }
}

/** A conversation of `turns` questions and answers; the last question is still being answered. */
function longConversation(turns: number) {
  const messages = Array.from({ length: turns }, (_, i) => [
    msg(`u${i}`, 'user', [{ type: 'text', text: `Question ${i}` }]),
    msg(`a${i}`, 'assistant', [{ type: 'text', text: `Answer ${i}` }]),
  ]).flat()
  return messages
}

test('a streamed chunk renders the answer being written, not the rest of the conversation', async () => {
  srv.detail.generating = true
  srv.detail.messages = [
    ...longConversation(5),
    msg('u5', 'user', [{ type: 'text', text: 'One more' }]),
  ]
  const stream = liveStream()
  server.use(http.get(`${API}/agent/sessions/s1/events`, () => stream.response()))
  renderAssistantPage('s1')
  stream.push(['start', { after: 'u5' }])
  stream.push(['message_start', { message_id: 'a5' }])
  stream.push(['text_delta', { message_id: 'a5', text: 'Partly' }])
  await screen.findByText('Partly')
  await whenIdle()
  const renders = await countRenders(async () => {
    stream.push(['text_delta', { message_id: 'a5', text: ' written' }])
    await screen.findByText('Partly written')
    await whenIdle()
  })
  expect(renders.get('AssistantMessage')).toBe(1)
  // Nor what is around it: the page's title reads the conversation, not its messages.
  const others = ['UserMessage', 'Composer', 'AssistantPage', 'SessionColumn']
  expect(others.map((name) => [name, renders.get(name)])).toEqual(others.map((name) => [name, 0]))
  stream.end()
})

test('opening a conversation fetches its messages with the page, before the page renders', async () => {
  srv.detail.messages = longConversation(1)
  const shownWhenAsked: boolean[] = []
  server.use(
    // The signed-in shell around the page.
    http.get(`${API}/account/me`, () => HttpResponse.json(signedIn)),
    http.get(`${API}/plugins/catalog`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/layouts/nav/:kind`, () =>
      HttpResponse.json({ scope_type: 'program', order: [], hidden: [] }),
    ),
    http.get(`${API}/agent/sessions/s1`, () => {
      shownWhenAsked.push(screen.queryByRole('region', { name: 'Conversation' }) !== null)
      return HttpResponse.json(srv.detail)
    }),
  )
  const queryClient = newQueryClient()
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: ['/p/p1/assistant/s1'] }),
  })
  render(
    <ModuleRegistry value={[auth, settings, academics, manifest]}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ModuleRegistry>,
  )
  expect(await screen.findByText('Answer 0')).toBeInTheDocument()
  expect(shownWhenAsked).toEqual([false])
})

test('opening another conversation on the page switches to it at once, its messages loading', async () => {
  srv.detail.messages = longConversation(1)
  srv.detail.session = session({ title: 'Lab questions' })
  server.use(
    http.get(`${API}/account/me`, () => HttpResponse.json(signedIn)),
    http.get(`${API}/plugins/catalog`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/layouts/nav/:kind`, () =>
      HttpResponse.json({ scope_type: 'program', order: [], hidden: [] }),
    ),
    http.get(`${API}/agent/sessions`, () =>
      HttpResponse.json({
        items: [srv.detail.session, session({ id: 's2', title: 'Essay plan' })],
      }),
    ),
    // The other conversation does not come during the test.
    http.get(`${API}/agent/sessions/s2`, () => new Promise<never>(() => {})),
  )
  const queryClient = newQueryClient()
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: ['/p/p1/assistant/s1'] }),
  })
  render(
    <ModuleRegistry value={[auth, settings, academics, manifest]}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ModuleRegistry>,
  )
  expect(await screen.findByText('Answer 0')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Essay plan' }))
  // Not left on the last conversation until the other one comes.
  await waitFor(() => expect(screen.queryByText('Answer 0')).not.toBeInTheDocument())
  expect(screen.getByRole('region', { name: 'Conversation' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Essay plan' })).toHaveAttribute('aria-current', 'true')
})

test('pointing at a conversation in the history fetches it before it is opened', async () => {
  srv.detail.session = session({ title: 'Lab questions' })
  const asked: string[] = []
  server.use(
    http.get(`${API}/agent/sessions`, () =>
      HttpResponse.json({
        items: [srv.detail.session, session({ id: 's2', title: 'Essay plan' })],
      }),
    ),
    http.get(`${API}/agent/sessions/:id`, ({ params }) => {
      asked.push(params.id as string)
      return HttpResponse.json(srv.detail)
    }),
  )
  renderAssistantPage()
  // Passing over one on the way elsewhere fetches nothing.
  const passed = await screen.findByRole('button', { name: 'Essay plan' })
  fireEvent.pointerEnter(passed)
  fireEvent.pointerLeave(passed)
  await userEvent.hover(screen.getByRole('button', { name: 'Lab questions' }))
  await waitFor(() => expect(asked).toEqual(['s1']))
})

test('the keyboard leaving one conversation does not cancel pointing at another', async () => {
  srv.detail.session = session({ title: 'Lab questions' })
  const asked: string[] = []
  server.use(
    http.get(`${API}/agent/sessions`, () =>
      HttpResponse.json({
        items: [srv.detail.session, session({ id: 's2', title: 'Essay plan' })],
      }),
    ),
    http.get(`${API}/agent/sessions/:id`, ({ params }) => {
      asked.push(params.id as string)
      return HttpResponse.json(srv.detail)
    }),
  )
  renderAssistantPage()
  const focused = await screen.findByRole('button', { name: 'Lab questions' })
  fireEvent.focus(focused)
  fireEvent.pointerEnter(screen.getByRole('button', { name: 'Essay plan' }))
  fireEvent.blur(focused)
  await waitFor(() => expect(asked).toEqual(['s2']))
})

/**
 * Stands in for the browser's IntersectionObserver for the messages of a conversation:
 * `near()` says the watched message came within reach, as it would once scrolled there.
 */
function watchMessages() {
  type Watch = { target: Element; callback: IntersectionObserverCallback }
  const watched = new Set<Watch>()
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      private readonly mine: Watch[] = []
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        if (!target.hasAttribute('data-message-id')) return
        const watch = { target, callback: this.callback }
        this.mine.push(watch)
        watched.add(watch)
      }
      unobserve() {}
      disconnect() {
        for (const watch of this.mine) watched.delete(watch)
      }
      takeRecords() {
        return []
      }
    },
  )
  return {
    watched: () => [...watched].map((w) => w.target.getAttribute('data-message-id')),
    near: () =>
      act(() => {
        for (const { target, callback } of watched)
          callback(
            [{ isIntersecting: true, target } as IntersectionObserverEntry],
            {} as IntersectionObserver,
          )
      }),
  }
}

test('a long conversation opens with its latest messages and renders earlier ones near the top', async () => {
  const top = watchMessages()
  // Idle moments also fill in earlier messages (conversation-window.test.tsx); here none comes,
  // so only the top coming near does.
  vi.stubGlobal('requestIdleCallback', () => 0)
  vi.stubGlobal('cancelIdleCallback', () => {})
  srv.detail.messages = longConversation(25)
  renderWithRouter(<Conversation sessionId="s1" pageScope={null} onCreated={() => {}} />)
  const shown = () => document.querySelectorAll('[data-slot=message-scroller-item]').length
  expect(await screen.findByText('Answer 24')).toBeInTheDocument()
  expect(shown()).toBe(20)
  expect(screen.queryByText('Question 14')).not.toBeInTheDocument()
  // It watches the first message shown.
  await waitFor(() => expect(top.watched()).toEqual(['u15']))
  top.near()
  expect(await screen.findByText('Question 5')).toBeInTheDocument()
  expect(shown()).toBe(40)
  await waitFor(() => expect(top.watched()).toEqual(['u5']))
  top.near()
  expect(await screen.findByText('Question 0')).toBeInTheDocument()
  expect(shown()).toBe(50)
  // Everything is there: nothing is left to watch for.
  await waitFor(() => expect(top.watched()).toEqual([]))
})
