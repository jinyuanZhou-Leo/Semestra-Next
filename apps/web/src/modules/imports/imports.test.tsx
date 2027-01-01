import type { ImportSessionDetail } from '@semestra/api-client'
import type { ImportItem, ItemData, ItemType } from './types'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { API, renderWithRouter, server } from '@/test-utils'
import { Toaster } from '@/ui/sonner'
import { countRenders, whenIdle } from '@/test-render-count'
import { CourseInfoFill } from './components/CourseInfoFill'
import { ImportDialog } from './components/ImportDialog'
import { ImportHost } from './components/ImportHost'
import { importPhoneHost } from './components/ImportPhoneHost'
import ImportNotice from './mobile/ImportNotice'
import { SessionView } from './components/SessionView'
import { wizardSource } from './entries'
import { errorMessage } from '@/lib/errors'
import { itemChanges, itemChips } from './labels'
import { finishImport, openImport } from './launcher'
import { ImportAssessmentFieldsSchema } from '@semestra/api-client/schemas'
import { m } from '@/paraglide/messages'

beforeEach(() => {
  server.use(
    // No unfinished import to resume (tests override it).
    http.get(`${API}/programs/:programId/imports`, () =>
      HttpResponse.json({ items: [], next_cursor: null }),
    ),
    // The upload size limit, and the reading job once a session starts (tests override both).
    http.get(`${API}/files-usage`, () =>
      HttpResponse.json({
        used_bytes: 0,
        files_bytes: 0,
        quota_bytes: 52_428_800,
        max_upload_bytes: 26_214_400,
        vector_files: 0,
      }),
    ),
    // Reading is available (tests that need it otherwise override this).
    http.get(`${API}/ai/status`, () =>
      HttpResponse.json({
        items: ['extraction', 'vision'].map((purpose) => ({
          purpose,
          available: true,
          provider_id: 'pv1',
          provider_name: 'DeepSeek',
          model: 'm',
          reason: null,
          provider_error: null,
        })),
      }),
    ),
    http.get(`${API}/jobs/j1`, () =>
      HttpResponse.json({
        id: 'j1',
        kind: 'imports.extract',
        status: 'running',
        progress: 0,
        step: null,
        step_current: null,
        step_total: null,
        attempts: 1,
        cancel_requested: false,
      }),
    ),
  )
})

function item<T extends ItemType>(
  overrides: Partial<Omit<ImportItem, 'type' | 'data'>> & {
    id: string
    type: T
    data: ItemData<T>
  },
): Extract<ImportItem, { type: T }> {
  return {
    session_id: 's1',
    evidence: {},
    confidence: {},
    decision: 'accept',
    issues: [],
    depends_on: [],
    result: null,
    position: 0,
    ...overrides,
  } as unknown as Extract<ImportItem, { type: T }>
}

function session(overrides: Partial<ImportSessionDetail> = {}): ImportSessionDetail {
  return {
    id: 's1',
    program_id: 'p1',
    source_kind: 'syllabus',
    target: { kind: 'course', course_id: 'c1' },
    status: 'ready',
    job_id: null,
    source_refs: [{ upload_id: 'u1', filename: 'mat137.pdf', status: 'done' }],
    source_meta: {},
    summary: { counts: { assessment: 2 }, accepted: { assessment: 2 }, issues: {} },
    error_code: null,
    created_at: '2026-09-01T10:00:00Z',
    updated_at: '2026-09-01T10:00:00Z',
    committed_at: null,
    items: [
      item({
        id: 'a1',
        type: 'assessment',
        data: { course_ref: 'course:c1', title: 'Midterm', weight: 30, due_text: 'Week 7' },
        issues: [{ code: 'import.date_unresolved', params: { text: 'Week 7' } }],
        evidence: { title: { upload_id: 'u1', page: 2, quote: 'Midterm 30%' } },
        confidence: { weight: 'low' },
      }),
      item({
        id: 'a2',
        type: 'assessment',
        position: 1,
        data: { course_ref: 'course:c1', title: 'Final exam', weight: 70, due_date: '2026-12-15' },
      }),
    ],
    ...overrides,
  }
}

function courses() {
  return http.get(`${API}/programs/p1/courses`, () =>
    HttpResponse.json({ items: [{ id: 'c1', code: 'MAT137Y1', title: 'Calculus' }] }),
  )
}

test("an assessment's more menu imports it as a to-do instead", async () => {
  const patched = vi.fn<(body: unknown) => void>()
  server.use(
    courses(),
    http.patch(`${API}/imports/s1/items/a2`, async ({ request }) => {
      patched(await request.json())
      return HttpResponse.json(session())
    }),
  )
  renderWithRouter(<SessionView session={session()} mode="direct" onDone={() => {}} />)
  const row = (await screen.findByDisplayValue('Final exam')).closest<HTMLElement>(
    '[data-import-item]',
  )!
  await userEvent.click(within(row).getByRole('button', { name: 'More' }))
  await userEvent.click(screen.getByRole('button', { name: 'Tasks', pressed: false }))
  await waitFor(() => expect(patched).toHaveBeenCalledWith({ type: 'task', only_touched: true }))
})

test('a name is edited in place and saved on blur', async () => {
  const patched = vi.fn<(body: unknown) => void>()
  server.use(
    courses(),
    http.patch(`${API}/imports/s1/items/a2`, async ({ request }) => {
      patched(await request.json())
      return HttpResponse.json(session())
    }),
  )
  renderWithRouter(<SessionView session={session()} mode="direct" onDone={() => {}} />)
  const name = await screen.findByDisplayValue('Final exam')
  await userEvent.clear(name)
  await userEvent.type(name, 'Final{Enter}')
  await waitFor(() =>
    expect(patched).toHaveBeenCalledWith({ data: { title: 'Final' }, only_touched: true }),
  )
})

test("a name can't be longer than the API accepts", async () => {
  server.use(courses())
  renderWithRouter(<SessionView session={session()} mode="direct" onDone={() => {}} />)
  expect(await screen.findByDisplayValue('Final exam')).toHaveAttribute(
    'maxlength',
    String(ImportAssessmentFieldsSchema.properties.title.maxLength),
  )
})

test('an import with nothing new says so in terms of what it read', async () => {
  const { unmount } = renderWithRouter(
    <SessionView
      session={session({ status: 'up_to_date', items: [] })}
      mode="direct"
      onDone={() => {}}
    />,
  )
  expect(await screen.findByText(m.imports_up_to_date_imported())).toBeInTheDocument()
  unmount()
  renderWithRouter(
    <SessionView
      session={session({ status: 'up_to_date', items: [], source_meta: { only: 'course_info' } })}
      mode="direct"
      onDone={() => {}}
    />,
  )
  expect(await screen.findByText(m.imports_up_to_date())).toBeInTheDocument()
})

test('the review groups items by course, marks problems and values to check on their cell', async () => {
  const patched = vi.fn<(body: unknown) => void>()
  server.use(
    courses(),
    http.patch(`${API}/imports/s1/items/a1`, async ({ request }) => {
      patched(await request.json())
      return HttpResponse.json(session())
    }),
  )
  renderWithRouter(
    <SessionView
      session={session({
        summary: {
          issues: { 'import.date_unresolved': 1 },
          weights: [{ course_ref: 'course:c1', total: 105, existing: 1, ok: false }],
        },
      })}
      mode="direct"
      onDone={() => {}}
    />,
  )
  expect(await screen.findByText('MAT137Y1 · Calculus')).toBeInTheDocument()
  // The total counts what the gradebook already has, said on hover.
  expect(screen.getByText(/Weights total 105%/)).toHaveTextContent(
    'Includes 1 already in the gradebook',
  )
  // The undated midterm's date and its uncertain weight are marked where they show.
  const midterm = screen.getByDisplayValue('Midterm').closest<HTMLElement>('[data-import-item]')!
  expect(within(midterm).getByRole('button', { name: 'Date' })).toBeInTheDocument()
  const weight = within(midterm).getByRole('button', { name: /30%.*Worth a check/ })

  // The footer points at it (nothing blocks importing), and opens the value that needs it.
  await userEvent.click(screen.getByRole('button', { name: '1 to check' }))
  expect(await screen.findByText("Couldn't work out the date “Week 7”")).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Import 2 items' })).toBeEnabled()
  await userEvent.keyboard('{Escape}')

  // "Looks right" keeps the value as read, which clears its mark.
  await userEvent.click(weight)
  await userEvent.click(await screen.findByRole('button', { name: 'Looks right' }))
  await waitFor(() =>
    expect(patched).toHaveBeenCalledWith({ confirmed: ['weight'], only_touched: true }),
  )
  // It closes rather than shrinking in place.
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Looks right' })).not.toBeInTheDocument(),
  )
})

test("an announcement's changes show old and new values, the sentence that says them and where each goes", async () => {
  server.use(courses())
  const changes = session({
    source_kind: 'lms_announcement',
    source_refs: [],
    source_meta: {
      lms: { kind: 'announcement', link_id: 'l1' },
      announcement: { id: 'n1', title: 'Lab 3 extension', posted_at: '2026-01-15T15:00:00Z' },
    } as ImportSessionDetail['source_meta'],
    summary: { counts: {}, accepted: {}, issues: {} },
    items: [
      item({
        id: 'u1',
        type: 'assessment_patch',
        data: {
          assessment_id: 'as1',
          label: 'Lab 3',
          changes: { due_date: { old: '2026-01-23', new: '2026-01-19', apply: true } },
        },
        evidence: { change: { quote: 'Lab 3 is now due Monday at 11:59 pm.' } },
      }),
      item({
        id: 'u2',
        type: 'class_change',
        position: 1,
        data: {
          meeting_id: 'm1',
          label: 'LEC0101 · Thu',
          original_date: '2026-01-22',
          cancelled: true,
          before: { start_time: '10:00:00', end_time: '11:00:00', location: 'BA1130' },
        },
        evidence: { change: { quote: "Thursday's lecture is cancelled." } },
      }),
      item({
        id: 'e1',
        type: 'event',
        position: 2,
        data: { course_ref: 'course:c1', title: 'Review session', date: '2026-01-20' },
      }),
    ],
  })
  server.use(http.get(`${API}/imports/s1`, () => HttpResponse.json(changes)))
  renderWithRouter(
    <ImportDialog
      request={{ programId: 'p1', mode: 'direct', source: 'session', sessionId: 's1' }}
      onClose={() => {}}
    />,
  )
  expect(await screen.findByText('Review changes in the announcement')).toBeInTheDocument()
  expect(screen.getByText(/Lab 3 extension · /)).toBeInTheDocument()

  const lab = screen.getByText('Lab 3').closest<HTMLElement>('[data-import-item]')!
  expect(within(lab).getByText(/Jan 23/).tagName).toBe('S')
  expect(lab).toHaveTextContent(/Due date.*Jan 19/)
  const lecture = screen.getByText('LEC0101 · Thu').closest<HTMLElement>('[data-import-item]')!
  expect(lecture).toHaveTextContent(/Jan 22.*Cancelled/)
  // Each is listed under what it changes: the class times, the events.
  expect(screen.getByText('Class times')).toBeInTheDocument()
  expect(screen.getByText('Events')).toBeInTheDocument()

  // Opened, a change shows the announcement's words and each change, which can be left out.
  await userEvent.click(within(lab).getByRole('button', { name: /Due date/ }))
  expect(await screen.findByText('Lab 3 is now due Monday at 11:59 pm.')).toBeInTheDocument()
  expect(screen.getByRole('checkbox', { name: /Due date/ })).toBeChecked()
  await userEvent.keyboard('{Escape}')
  await userEvent.click(within(lecture).getByRole('button', { name: /Jan 22/ }))
  expect(await screen.findByText("Thursday's lecture is cancelled.")).toBeInTheDocument()
})

test('saving commits the accepted items and reports what was written', async () => {
  server.use(courses())
  const commit = vi.fn<(body: unknown) => void>()
  server.use(
    http.post(`${API}/imports/s1:commit`, async ({ request }) => {
      commit(await request.json())
      const done = session({
        status: 'committed',
        summary: { created: 2, updated: 0 },
        items: session().items.map((i) => ({ ...i, result: { created_id: `x-${i.id}` } })),
      })
      return HttpResponse.json({ session: done, created: 2, updated: 0, failed: 0 })
    }),
  )
  const onDone = vi.fn<(session: ImportSessionDetail | null) => void>()
  renderWithRouter(<SessionView session={session()} mode="direct" onDone={onDone} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Import 2 items' }))
  await waitFor(() => expect(onDone).toHaveBeenCalled())
  expect(commit).toHaveBeenCalledWith({})
  expect(onDone.mock.calls[0]?.[0]).toMatchObject({ status: 'committed' })
})

test('unticking an item rejects it', async () => {
  server.use(courses())
  const update = vi.fn<(body: unknown) => void>()
  server.use(
    http.patch(`${API}/imports/s1/items/a2`, async ({ request }) => {
      update(await request.json())
      return HttpResponse.json(session())
    }),
  )
  renderWithRouter(<SessionView session={session()} mode="direct" onDone={() => {}} />)
  await userEvent.click(await screen.findByRole('checkbox', { name: 'Import Final exam' }))
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith({ decision: 'reject', only_touched: true }),
  )
})

test('an answer that changes one item renders that row, not the others', async () => {
  server.use(
    courses(),
    http.get(`${API}/programs/:programId/imports`, () =>
      HttpResponse.json({ items: [{ ...session(), items: undefined }], next_cursor: null }),
    ),
    http.get(`${API}/imports/s1`, () => HttpResponse.json(session())),
    http.patch(`${API}/imports/s1/items/a2`, () => {
      const [, final] = session().items
      return HttpResponse.json({ ...session(), items: [{ ...final, decision: 'reject' }] })
    }),
  )
  renderWithRouter(
    <ImportDialog
      request={{
        programId: 'p1',
        source: 'syllabus',
        target: { kind: 'course', course_id: 'c1' },
        mode: 'direct',
      }}
      onClose={() => {}}
    />,
  )
  const box = await screen.findByRole('checkbox', { name: 'Import Final exam' })
  await whenIdle()
  const renders = await countRenders(async () => {
    await userEvent.click(box)
    await waitFor(() => expect(box).not.toBeChecked())
    await whenIdle()
  })
  expect(renders.get('ReviewRow')).toBe(1)
})

test('discarding a reading by AI asks first, then ends the import', async () => {
  server.use(courses())
  const discard = vi.fn<() => void>()
  server.use(
    http.post(`${API}/imports/s1:discard`, () => {
      discard()
      return HttpResponse.json({ ...session(), status: 'discarded' })
    }),
  )
  const onDone = vi.fn<(session: ImportSessionDetail | null) => void>()
  renderWithRouter(<SessionView session={session()} mode="direct" onDone={onDone} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Discard' }))
  const confirm = await screen.findByRole('alertdialog')
  expect(discard).not.toHaveBeenCalled()
  await userEvent.click(within(confirm).getByRole('button', { name: 'Discard' }))
  await waitFor(() => expect(onDone).toHaveBeenCalledWith(null))
  expect(discard).toHaveBeenCalled()
})

test('the wizard source turns accepted courses into drafts and commits them once created', async () => {
  const wizardSession = session({
    target: { kind: 'term_wizard' },
    items: [
      item({
        id: 'k1',
        type: 'course',
        data: { code: 'MAT137Y1', title: 'Calculus', planned_terms: 2 },
      }),
      item({ id: 'k2', type: 'course', decision: 'reject', data: { title: 'Duplicate' } }),
      // Named on its source: the same in every import of it.
      item({ id: 'k3', type: 'course', data: { title: 'Physics', source_ref: 'lms:c:7' } }),
    ],
  })
  const source = wizardSource('syllabus')
  const drafts = source.launch({ programId: 'p1', startDate: '2026-09-01', endDate: '2026-12-20' })
  finishImport({ session: wizardSession })
  const result = await drafts
  expect(result).toEqual([
    expect.objectContaining({
      code: 'MAT137Y1',
      title: 'Calculus',
      plannedTerms: 2,
      source: { kind: 'syllabus', ref: 'k1' },
      extras: { importSessionId: 's1', importItemId: 'k1' },
    }),
    expect.objectContaining({ title: 'Physics', source: { kind: 'syllabus', ref: 'lms:c:7' } }),
  ])

  const commit = vi.fn<(body: unknown) => void>()
  server.use(
    http.post(`${API}/imports/s1:commit`, async ({ request }) => {
      commit(await request.json())
      return HttpResponse.json({ session: wizardSession, created: 1, updated: 0, failed: 0 })
    }),
  )
  await source.onCoursesCreated?.([{ draft: result[0]!, courseId: 'new-course' }])
  expect(commit).toHaveBeenCalledWith({
    wizard_courses: [{ item_id: 'k1', course_id: 'new-course' }],
  })
})

test('discarding the wizard draft discards every import started for a new term, whatever its dates', async () => {
  const target = { kind: 'term_wizard', start_date: '2026-09-01', end_date: '2026-12-20' } as const
  server.use(
    http.get(`${API}/programs/:programId/imports`, () =>
      HttpResponse.json({
        items: [
          // Closed half-way, and one from before the dates were changed: both the draft's.
          session({ id: 'open', status: 'extracting', target: { ...target, term_id: null } }),
          session({
            id: 'earlier',
            target: { ...target, start_date: '2027-01-04', term_id: null },
          }),
          // Another source's, and one for a term that exists: left alone.
          session({ id: 'ics', source_kind: 'ics', target: { ...target, term_id: null } }),
          session({ id: 'existing', target: { ...target, term_id: 't1' } }),
        ],
        next_cursor: null,
      }),
    ),
  )
  const discarded: string[] = []
  server.use(
    http.post(`${API}/imports/:id\\:discard`, ({ params }) => {
      discarded.push(String(params.id))
      return HttpResponse.json(session({ status: 'discarded' }))
    }),
  )
  await wizardSource('syllabus').onDraftDiscarded?.({ programId: 'p1', startDate: '2026-12-01' })
  expect(discarded.toSorted()).toEqual(['earlier', 'open'])
})

test('a kept draft reads its courses back from their import, and says which import is gone', async () => {
  const kept = session({
    target: { kind: 'term_wizard', term_id: null },
    items: [
      item({ id: 'k1', type: 'course', data: { title: 'Calculus', description: 'Limits.' } }),
    ],
  })
  server.use(
    http.get(`${API}/imports/s1`, () => HttpResponse.json(kept)),
    http.get(`${API}/imports/gone`, () =>
      HttpResponse.json({ error: { code: 'common.not_found', params: {} } }, { status: 404 }),
    ),
  )
  const stored = (sessionId: string, itemId: string) => ({
    title: 'Calculus',
    source: { kind: 'syllabus', ref: itemId },
    extras: { importSessionId: sessionId, importItemId: itemId },
  })
  const restored = await wizardSource('syllabus').restore?.([
    stored('s1', 'k1'),
    stored('gone', 'k2'),
  ])
  expect(restored?.[0]?.description).toBe('Limits.')
  expect(restored?.[1]).toBeNull()
})

test('a picker whose pick is final hands the wizard its session without a review', async () => {
  const picked = session({ id: 's9', target: { kind: 'term_wizard' }, items: [] })
  const outcome = openImport({
    programId: 'p1',
    mode: 'wizard',
    source: 'picker',
    picker: {
      title: () => 'Pick',
      hint: () => 'Pick some',
      component: ({ onStarted }) => (
        <button type="button" onClick={() => onStarted(picked)}>
          Start
        </button>
      ),
      final: true,
    },
  })
  renderWithRouter(<ImportHost />)
  await userEvent.click(await screen.findByRole('button', { name: 'Start' }))
  expect(await outcome).toEqual({ session: picked })
})

test.each([
  [null, 'Continue in New term to add these courses'],
  ['t1', 'Continue from that term’s Add course menu'],
])(
  "a term's unfinished import opened from the history says where to continue it (term %s)",
  async (termId, hint) => {
    server.use(courses())
    const waiting = session({ target: { kind: 'term_wizard', term_id: termId } })
    renderWithRouter(<SessionView session={waiting} mode="direct" onDone={() => {}} />)
    expect(await screen.findByText(hint)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Import/ })).not.toBeInTheDocument()
  },
)

test('opening a second import cancels the first', async () => {
  const first = openImport({
    programId: 'p1',
    source: 'ics',
    target: { kind: 'term_wizard' },
    mode: 'wizard',
  })
  const second = openImport({
    programId: 'p1',
    source: 'text',
    target: { kind: 'term_wizard' },
    mode: 'wizard',
  })
  expect(await first).toBeNull()
  finishImport(null)
  expect(await second).toBeNull()
})

test('an edit is saved on blur and the commit waits for it', async () => {
  server.use(courses())
  const calls: string[] = []
  server.use(
    http.patch(`${API}/imports/s1/items/a1`, async ({ request }) => {
      calls.push(`patch ${JSON.stringify(await request.json())}`)
      return HttpResponse.json(session())
    }),
    http.post(`${API}/imports/s1:commit`, () => {
      calls.push('commit')
      return HttpResponse.json({
        session: session({ status: 'committed' }),
        created: 2,
        updated: 0,
        failed: 0,
      })
    }),
  )
  renderWithRouter(<SessionView session={session()} mode="direct" onDone={() => {}} />)
  const midterm = (await screen.findByDisplayValue('Midterm')).closest<HTMLElement>(
    '[data-import-item]',
  )!
  await userEvent.click(within(midterm).getByRole('button', { name: /30%/ }))
  const weight = await screen.findByLabelText('Weight (%)')
  await userEvent.clear(weight)
  await userEvent.type(weight, '35')
  await userEvent.click(screen.getByRole('button', { name: 'Import 2 items' }))
  await waitFor(() =>
    expect(calls).toEqual(['patch {"data":{"weight":35},"only_touched":true}', 'commit']),
  )
})

/** A held PATCH on a1 and a record of the commits sent. */
function heldEdit() {
  const committed = vi.fn<() => void>()
  let answer: (ok: boolean) => void = () => {}
  const held = new Promise<boolean>((resolve) => {
    answer = resolve
  })
  server.use(
    courses(),
    http.patch(`${API}/imports/s1/items/a1`, async () => {
      if (await held) return HttpResponse.json(session())
      return HttpResponse.json(
        { error: { code: 'common.internal', params: {}, request_id: 'r' } },
        { status: 500 },
      )
    }),
    http.post(`${API}/imports/s1:commit`, () => {
      committed()
      return HttpResponse.json({
        session: session({ status: 'committed' }),
        created: 2,
        updated: 0,
        failed: 0,
      })
    }),
  )
  // A held request would keep this session's queue busy for later tests.
  onTestFinished(() => answer(true))
  return { committed, answer: (ok: boolean) => answer(ok) }
}

test('an edit that fails to save stops the import, which can then be tried again', async () => {
  const edit = heldEdit()
  const onDone = vi.fn<(session: ImportSessionDetail | null) => void>()
  renderWithRouter(
    <>
      <SessionView session={session()} mode="direct" onDone={onDone} />
      <Toaster />
    </>,
  )
  const midterm = (await screen.findByDisplayValue('Midterm')).closest<HTMLElement>(
    '[data-import-item]',
  )!
  await userEvent.click(within(midterm).getByRole('button', { name: /30%/ }))
  const weight = await screen.findByLabelText('Weight (%)')
  await userEvent.clear(weight)
  await userEvent.type(weight, '35')
  const importButton = screen.getByRole('button', { name: 'Import 2 items' })
  await userEvent.click(importButton)
  edit.answer(false)
  expect(await screen.findByText(m.imports_edits_not_saved())).toBeInTheDocument()
  await waitFor(() => expect(importButton).toBeEnabled())
  expect(edit.committed).not.toHaveBeenCalled()
  expect(onDone).not.toHaveBeenCalled()

  await userEvent.click(importButton)
  await waitFor(() => expect(onDone).toHaveBeenCalled())
  expect(edit.committed).toHaveBeenCalledTimes(1)
})

test('the commit waits for a box still being saved', async () => {
  const edit = heldEdit()
  const onDone = vi.fn<(session: ImportSessionDetail | null) => void>()
  renderWithRouter(<SessionView session={session()} mode="direct" onDone={onDone} />)
  await userEvent.click(await screen.findByRole('checkbox', { name: 'Import Midterm' }))
  const importButton = screen.getByRole('button', { name: 'Import 2 items' })
  await userEvent.click(importButton)
  // Held: the button says it is working and nothing has been sent.
  await waitFor(() => expect(importButton).toBeDisabled())
  expect(edit.committed).not.toHaveBeenCalled()
  edit.answer(true)
  await waitFor(() => expect(onDone).toHaveBeenCalled())
  expect(edit.committed).toHaveBeenCalledTimes(1)
})

/** The dialog on an import of one event, whose edits the server applies. */
function eventReview(data: ItemData<'event'>) {
  let event = item({ id: 'e1', type: 'event', data })
  server.use(
    courses(),
    http.get(`${API}/imports/s1`, () => HttpResponse.json(session({ items: [event] }))),
    http.patch(`${API}/imports/s1/items/e1`, async ({ request }) => {
      const body = (await request.json()) as { data: Partial<ItemData<'event'>> }
      event = { ...event, data: { ...event.data, ...body.data } }
      return HttpResponse.json(session({ items: [event] }))
    }),
  )
  renderWithRouter(
    <ImportDialog
      request={{ programId: 'p1', mode: 'direct', source: 'session', sessionId: 's1' }}
      onClose={() => {}}
    />,
  )
}

test('turning an event all day leaves the popover it was turned on in open', async () => {
  eventReview({
    course_ref: 'course:c1',
    title: 'Review session',
    date: '2026-01-20',
    start_time: '14:00:00',
  })
  await userEvent.click(await screen.findByRole('button', { name: /Jan 20/ }))
  const allDay = await screen.findByRole('switch', { name: 'All day' })
  await userEvent.click(allDay)
  // Its time chip goes; the popover stays.
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: /14:00/ })).not.toBeInTheDocument(),
  )
  expect(screen.getByRole('switch', { name: 'All day' })).toBeChecked()
})

test("setting an event's start time keeps the end time field beside it", async () => {
  eventReview({ course_ref: 'course:c1', title: 'Review session', date: '2026-01-20' })
  await userEvent.click(await screen.findByRole('button', { name: /Jan 20/ }))
  await userEvent.type(await screen.findByLabelText('Starts'), '14:00')
  await userEvent.tab()
  // The time now has its own chip.
  expect(await screen.findByRole('button', { name: /14:00/ })).toBeInTheDocument()
  expect(screen.getByLabelText('Ends')).toBeInTheDocument()
})

test('a to-do imported before shows its changes, each of which can be left out', async () => {
  const lab = item({
    id: 't1',
    type: 'task_patch',
    data: {
      task_id: 'task1',
      label: 'Lab 2 report',
      changes: { due_date: { old: '2026-02-06', new: '2026-02-13', apply: true } },
    },
  })
  const update = vi.fn<(body: unknown) => void>()
  server.use(
    courses(),
    http.patch(`${API}/imports/s1/items/t1`, async ({ request }) => {
      update(await request.json())
      return HttpResponse.json(session({ items: [lab] }))
    }),
  )
  renderWithRouter(
    <SessionView session={session({ items: [lab] })} mode="direct" onDone={() => {}} />,
  )
  const row = (await screen.findByText('Lab 2 report')).closest<HTMLElement>('[data-import-item]')!
  await userEvent.click(within(row).getByRole('button', { name: /Due date/ }))
  await userEvent.click(screen.getByRole('checkbox', { name: /Due date/ }))
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith({
      data: { changes: { due_date: { old: '2026-02-06', new: '2026-02-13', apply: false } } },
      only_touched: true,
    }),
  )
})

test("a category row says which of the course's categories it goes into, and can be changed", async () => {
  const groups = session({
    source_kind: 'lms',
    items: [
      item({
        id: 'g1',
        type: 'category',
        data: { course_ref: 'course:c1', name: 'Midterms', key: 'exam' },
      }),
      item({
        id: 'g2',
        type: 'category',
        position: 1,
        data: { course_ref: 'course:c1', name: 'Bonus' },
      }),
    ],
  })
  const patches: unknown[] = []
  server.use(
    courses(),
    http.get(`${API}/courses/c1/gradebook`, () =>
      HttpResponse.json({ categories: [{ id: 'k1', key: 'exam', name: 'Exam' }] }),
    ),
    http.get(`${API}/imports/s1`, () => HttpResponse.json(groups)),
    http.patch(`${API}/imports/s1/items/g1`, async ({ request }) => {
      patches.push(await request.json())
      return HttpResponse.json(groups)
    }),
  )
  renderWithRouter(<SessionView session={groups} mode="direct" onDone={() => {}} />)
  const midterms = (await screen.findByText('Midterms')).closest<HTMLElement>('[data-import-item]')!
  expect(await within(midterms).findByText('Into Exam')).toBeInTheDocument()
  expect(
    within(screen.getByDisplayValue('Bonus').closest<HTMLElement>('[data-import-item]')!).getByText(
      'New category',
    ),
  ).toBeInTheDocument()

  // Where it goes is a menu; a new category takes its own name.
  await userEvent.click(within(midterms).getByRole('button', { name: 'Into Exam' }))
  await userEvent.click(await screen.findByRole('menuitemradio', { name: 'New category' }))
  await waitFor(() => expect(patches).toEqual([{ data: { key: null }, only_touched: true }]))
})

test('a meeting shows its day, time, place and how many of its dates are cancelled', () => {
  const meeting = item({
    id: 'm1',
    type: 'meeting',
    data: {
      course_ref: 'item:c1',
      weekday: 1,
      start_time: '10:00:00',
      end_time: '11:00:00',
      location: 'BA 1180',
      exceptions: ['2026-10-12', '2026-10-26'],
    },
  })
  expect(itemChips(meeting).map((chip) => chip.text)).toEqual([
    'Monday',
    '10:00–11:00',
    'BA 1180',
    '2 cancelled dates',
  ])
})

// The upload goes through XMLHttpRequest, which jsdom treats as cross-origin to the API.
const CORS = {
  'Access-Control-Allow-Origin': window.location.origin,
  'Access-Control-Allow-Credentials': 'true',
  'Access-Control-Allow-Headers': '*',
}

function upload(delayMs = 0) {
  return [
    http.options(
      `${API}/imports/uploads`,
      () => new HttpResponse(null, { status: 204, headers: CORS }),
    ),
    http.post(`${API}/imports/uploads`, async () => {
      await new Promise((resolve) => setTimeout(resolve, delayMs))
      return HttpResponse.json(
        { id: 'u1', filename: 'plan.ics', mime_type: 'text/calendar', size_bytes: 4 },
        { headers: CORS },
      )
    }),
  ]
}

function icsRequest(source: 'ics' | 'syllabus' = 'ics') {
  return {
    programId: 'p1',
    source,
    target: { kind: 'course', course_id: 'c1' },
    mode: 'direct',
  } as const
}

async function pickFile(name = 'plan.ics') {
  await userEvent.upload(
    document.querySelector<HTMLInputElement>('input[type=file]')!,
    new File(['x'], name),
  )
}

test('the Read button shows the upload and the extraction, then opens the review', async () => {
  const extracting = session({ status: 'extracting', job_id: 'j1', items: [] })
  const states = [extracting, session()]
  server.use(
    courses(),
    ...upload(),
    http.post(`${API}/programs/p1/imports`, () => HttpResponse.json(extracting)),
    http.get(`${API}/imports/s1`, () =>
      HttpResponse.json(states.length > 1 ? states.shift() : states[0]),
    ),
    http.get(`${API}/jobs/j1`, () =>
      HttpResponse.json({
        id: 'j1',
        kind: 'imports.extract',
        status: 'running',
        progress: 50,
        step: null,
        step_current: null,
        step_total: null,
        attempts: 1,
        cancel_requested: false,
      }),
    ),
  )
  const closed = vi.fn<(outcome: unknown) => void>()
  renderWithRouter(
    <ImportDialog
      request={{
        programId: 'p1',
        source: 'ics',
        target: { kind: 'course', course_id: 'c1' },
        mode: 'direct',
      }}
      onClose={closed}
    />,
  )
  const read = await screen.findByRole('button', { name: 'Read' })
  expect(read).toBeDisabled()
  await userEvent.upload(
    document.querySelector<HTMLInputElement>('input[type=file]')!,
    new File(['x'], 'plan.ics'),
  )
  await userEvent.click(read)
  // The files stay listed with their state while the button carries the progress.
  expect(await screen.findByText('mat137.pdf')).toBeInTheDocument()
  expect(await screen.findByRole('button', { name: /Working…, 60%/ })).toBeDisabled()
  expect(await screen.findAllByDisplayValue('Midterm', {}, { timeout: 8000 })).not.toHaveLength(0)
}, 15_000)

test('stopping during the upload shows no error and never creates the session', async () => {
  const create = vi.fn<() => void>()
  server.use(
    ...upload(5_000),
    http.post(`${API}/programs/p1/imports`, () => {
      create()
      return HttpResponse.json(session({ status: 'extracting', job_id: 'j1', items: [] }))
    }),
  )
  renderWithRouter(<ImportDialog request={icsRequest()} onClose={() => {}} />)
  await screen.findByRole('button', { name: 'Read' })
  await pickFile()
  await userEvent.click(screen.getByRole('button', { name: 'Read' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Stop' }))
  // The file can be changed again and no reason is shown.
  expect(await screen.findByRole('button', { name: 'Remove plan.ics' })).toBeInTheDocument()
  expect(screen.queryByText(/went wrong|failed/i)).toBeNull()
  expect(create).not.toHaveBeenCalled()
})

test('stopping while reading discards the session and returns to the start', async () => {
  const discarded = vi.fn<() => void>()
  let status: 'extracting' | 'discarded' = 'extracting'
  server.use(
    ...upload(),
    http.post(`${API}/programs/p1/imports`, () =>
      HttpResponse.json(session({ status: 'extracting', job_id: 'j1', items: [] })),
    ),
    http.get(`${API}/imports/s1`, () =>
      HttpResponse.json(
        session({ status, job_id: status === 'extracting' ? 'j1' : null, items: [] }),
      ),
    ),
    http.get(`${API}/jobs/j1`, () =>
      HttpResponse.json({
        id: 'j1',
        kind: 'imports.extract',
        status: 'running',
        progress: 10,
        step: null,
        step_current: null,
        step_total: null,
        attempts: 1,
        cancel_requested: false,
      }),
    ),
    http.post(`${API}/imports/s1\\:discard`, () => {
      discarded()
      status = 'discarded'
      return HttpResponse.json(session({ status: 'discarded', items: [] }))
    }),
  )
  renderWithRouter(<ImportDialog request={icsRequest()} onClose={() => {}} />)
  await screen.findByRole('button', { name: 'Read' })
  await pickFile()
  await userEvent.click(screen.getByRole('button', { name: 'Read' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Stop' }))
  await waitFor(() => expect(discarded).toHaveBeenCalledOnce())
  expect(await screen.findByRole('button', { name: 'Read' })).toBeEnabled()
})

test('a reading that failed while away says why, and closing it ends the import', async () => {
  let discarded = false
  server.use(
    http.get(`${API}/imports/s1`, () =>
      HttpResponse.json(session({ status: 'failed', error_code: 'import.no_content', items: [] })),
    ),
    http.post(`${API}/imports/s1:discard`, () => {
      discarded = true
      return HttpResponse.json(session({ status: 'discarded', items: [] }))
    }),
  )
  const closed = vi.fn<(outcome: unknown) => void>()
  renderWithRouter(
    <ImportDialog
      request={{ programId: 'p1', mode: 'direct', source: 'session', sessionId: 's1' }}
      onClose={closed}
    />,
  )
  expect(
    await screen.findByText(errorMessage({ error: { code: 'import.no_content', params: {} } })),
  ).toBeInTheDocument()
  await userEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!)
  expect(closed).toHaveBeenCalledWith(null)
  await waitFor(() => expect(discarded).toBe(true))
})

test("a retry that fails shows its own reason, not the failed session's", async () => {
  let attempts = 0
  let discarded = false
  server.use(
    ...upload(),
    // Trying again: the failure that was seen ends.
    http.post(`${API}/imports/s1:discard`, () => {
      discarded = true
      return HttpResponse.json(session({ status: 'discarded', items: [] }))
    }),
    http.post(`${API}/programs/p1/imports`, () => {
      attempts += 1
      if (attempts === 1) {
        return HttpResponse.json(
          session({ status: 'failed', error_code: 'import.no_content', items: [] }),
        )
      }
      return HttpResponse.json(
        { error: { code: 'import.file_too_complex', params: {}, request_id: 'r' } },
        { status: 422 },
      )
    }),
    http.get(`${API}/imports/s1`, () =>
      HttpResponse.json(session({ status: 'failed', error_code: 'import.no_content', items: [] })),
    ),
  )
  renderWithRouter(<ImportDialog request={icsRequest()} onClose={() => {}} />)
  await screen.findByRole('button', { name: 'Read' })
  await pickFile()
  await userEvent.click(screen.getByRole('button', { name: 'Read' }))
  const retry = await screen.findByRole('button', { name: 'Retry' })
  expect(
    screen.getByText(errorMessage({ error: { code: 'import.no_content', params: {} } })),
  ).toBeInTheDocument()
  await userEvent.click(retry)
  expect(
    await screen.findByText(
      errorMessage({ error: { code: 'import.file_too_complex', params: {} } }),
    ),
  ).toBeInTheDocument()
  expect(
    screen.queryByText(errorMessage({ error: { code: 'import.no_content', params: {} } })),
  ).toBeNull()
  expect(discarded).toBe(true)
})

test('a single-file source replaces the file, a multi-file one adds to the list', async () => {
  server.use(
    http.get(`${API}/ai/status`, () =>
      HttpResponse.json({ items: [{ purpose: 'extraction', available: true }] }),
    ),
  )
  const { unmount } = renderWithRouter(
    <ImportDialog request={icsRequest('syllabus')} onClose={() => {}} />,
  )
  await screen.findByText('Drop files here, or choose them')
  await pickFile('a.pdf')
  await pickFile('b.pdf')
  expect(await screen.findByText('a.pdf')).toBeInTheDocument()
  expect(screen.getByText('b.pdf')).toBeInTheDocument()
  unmount()
  renderWithRouter(<ImportDialog request={icsRequest('ics')} onClose={() => {}} />)
  await screen.findByText('Drop a file here, or choose one')
  await pickFile('a.ics')
  await pickFile('b.ics')
  expect(await screen.findByText('b.ics')).toBeInTheDocument()
  expect(screen.queryByText('a.ics')).toBeNull()
})

test('a course file is read where it is, without uploading it again', async () => {
  let body: Record<string, unknown> | null = null
  server.use(
    http.get(`${API}/ai/status`, () =>
      HttpResponse.json({ items: [{ purpose: 'extraction', available: true }] }),
    ),
    http.get(`${API}/courses/c1/files`, () =>
      HttpResponse.json({
        folders: [],
        items: [
          {
            id: 'f1',
            course_id: 'c1',
            folder_id: null,
            kind: 'file',
            display_name: 'syllabus.pdf',
            original_name: 'syllabus.pdf',
            mime_type: 'application/pdf',
            size_bytes: 2048,
            sha256: 'aa',
            url: null,
            stored: true,
            follows_source: false,
            local_copy: null,
            pinned: false,
            source_kind: null,
            doc_status: 'ready',
            doc_error_code: null,
            page_count: 3,
            ocr_skipped_pages: 0,
            ocr_paused: false,
            job_id: null,
            created_at: '2026-01-10T12:00:00Z',
            updated_at: '2026-01-10T12:00:00Z',
          },
        ],
        next_cursor: null,
      }),
    ),
    http.post(`${API}/programs/p1/imports`, async ({ request }) => {
      body = (await request.json()) as Record<string, unknown>
      return HttpResponse.json(session({ status: 'extracting', job_id: 'j1', items: [] }))
    }),
  )
  renderWithRouter(<ImportDialog request={icsRequest('syllabus')} onClose={() => {}} />)
  await userEvent.click(await screen.findByRole('button', { name: 'From course files' }))
  await userEvent.click(await screen.findByRole('checkbox', { name: /syllabus\.pdf/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Read' }))
  await waitFor(() => expect(body).not.toBeNull())
  expect(body).toMatchObject({ upload_ids: [], file_item_ids: ['f1'] })
})

test('a session started elsewhere shows its check before the review opens', async () => {
  const states = [session({ status: 'extracting', job_id: 'j1', items: [] }), session()]
  server.use(
    courses(),
    http.get(`${API}/imports/s1`, () =>
      HttpResponse.json(states.length > 1 ? states.shift() : states[0]),
    ),
    http.get(`${API}/jobs/j1`, () =>
      HttpResponse.json({
        id: 'j1',
        kind: 'imports.extract',
        status: 'running',
        progress: 30,
        step: null,
        step_current: null,
        step_total: null,
        attempts: 1,
        cancel_requested: false,
      }),
    ),
  )
  renderWithRouter(
    <ImportDialog
      request={{
        programId: 'p1',
        source: 'session',
        sessionId: 's1',
        title: () => 'Canvas',
        mode: 'direct',
      }}
      onClose={() => {}}
    />,
  )
  expect(await screen.findByRole('button', { name: /Working…/ })).toBeDisabled()
  expect(await screen.findByRole('button', { name: 'Done' }, { timeout: 8000 })).toBeInTheDocument()
  expect(
    (await screen.findAllByDisplayValue('Midterm', {}, { timeout: 8000 })).length,
  ).toBeGreaterThan(0)
}, 20_000)

test('edits are saved one after another and merged into the session', async () => {
  server.use(courses())
  const order: string[] = []
  let release: () => void = () => {}
  const first = new Promise<void>((resolve) => {
    release = resolve
  })
  server.use(
    http.patch(`${API}/imports/s1/items/a1`, async ({ request }) => {
      const body = (await request.json()) as { data: { weight: number } }
      order.push(`start ${body.data.weight}`)
      if (body.data.weight === 35) await first
      order.push(`end ${body.data.weight}`)
      // Only the touched item comes back; the others stay as they are.
      const touched = session().items.filter((i) => i.id === 'a1')
      return HttpResponse.json({ ...session(), items: touched })
    }),
  )
  renderWithRouter(<SessionView session={session()} mode="direct" onDone={() => {}} />)
  const midterm = (await screen.findByDisplayValue('Midterm')).closest<HTMLElement>(
    '[data-import-item]',
  )!
  await userEvent.click(within(midterm).getByRole('button', { name: /30%/ }))
  const weight = await screen.findByLabelText('Weight (%)')
  await userEvent.clear(weight)
  await userEvent.type(weight, '35')
  await userEvent.tab()
  await userEvent.clear(weight)
  await userEvent.type(weight, '40')
  await userEvent.tab()
  release()
  await waitFor(() => expect(order).toEqual(['start 35', 'end 35', 'start 40', 'end 40']))
  expect(screen.getByDisplayValue('Final exam')).toBeInTheDocument()
})

function courseFile(id: string, name: string, created: string) {
  return {
    id,
    course_id: 'c1',
    folder_id: null,
    kind: 'file',
    display_name: name,
    original_name: name,
    mime_type: 'application/pdf',
    size_bytes: 2048,
    sha256: id,
    url: null,
    stored: true,
    follows_source: false,
    local_copy: null,
    pinned: false,
    source_kind: null,
    doc_status: 'ready',
    doc_error_code: null,
    page_count: 3,
    ocr_skipped_pages: 0,
    ocr_paused: false,
    job_id: null,
    source_name: null,
    unseen: false,
    created_at: created,
    updated_at: created,
    modified_at: created,
  } as const
}

test('reading course info from settings applies only the ticked fields', async () => {
  const patch = item({
    id: 'p1',
    type: 'course_patch',
    data: {
      course_id: 'c1',
      changes: { credits: { old: 0.5, new: 1 }, website_url: { old: null, new: 'https://x.ca' } },
    },
  })
  let created: Record<string, unknown> | null = null
  const commit = vi.fn<(body: unknown) => void>()
  const meta = { source_meta: { only: 'course_info' } }
  const reading = session({ ...meta, status: 'extracting', job_id: 'j1', items: [] })
  const read = session({ ...meta, items: [patch] })
  server.use(
    http.get(`${API}/ai/status`, () =>
      HttpResponse.json({
        items: [
          {
            purpose: 'extraction',
            available: true,
            source: 'assignment',
            provider_id: 'a',
            provider_kind: 'anthropic',
            provider_name: 'Anthropic',
            model: 'claude-haiku-5-5',
          },
        ],
      }),
    ),
    http.get(`${API}/courses/c1/files`, () =>
      HttpResponse.json({
        folders: [],
        items: [courseFile('f1', 'syllabus.pdf', '2026-09-01T00:00:00Z')],
        next_cursor: null,
      }),
    ),
    http.post(`${API}/programs/p1/imports`, async ({ request }) => {
      created = (await request.json()) as Record<string, unknown>
      return HttpResponse.json(reading)
    }),
    // Once started it is the course's unfinished import, read and waiting for review.
    http.get(`${API}/programs/:programId/imports`, () =>
      HttpResponse.json({
        items: created ? [{ ...read, items: undefined }] : [],
        next_cursor: null,
      }),
    ),
    http.get(`${API}/imports/s1`, () => HttpResponse.json(read)),
    http.patch(`${API}/imports/s1/items/p1`, () =>
      HttpResponse.json(
        session({
          ...meta,
          items: [
            {
              ...patch,
              data: {
                ...patch.data,
                changes: {
                  credits: { old: 0.5, new: 1 },
                  website_url: { old: null, new: 'https://x.ca', apply: false },
                },
              },
            },
          ],
        }),
      ),
    ),
    http.post(`${API}/imports/s1:commit`, async ({ request }) => {
      commit(await request.json())
      return HttpResponse.json({
        session: session({ ...meta, status: 'committed', items: [patch] }),
        created: 0,
        updated: 1,
        failed: 0,
      })
    }),
  )
  const onApplied = vi.fn<() => void>()
  renderWithRouter(
    <>
      <CourseInfoFill programId="p1" courseId="c1" onApplied={onApplied} />
      <ImportHost />
    </>,
  )
  await userEvent.click(await screen.findByRole('button', { name: 'Choose file…' }))
  const picking = await screen.findByRole('dialog', { name: 'Read from a file' })
  await userEvent.click(await within(picking).findByRole('radio', { name: /syllabus\.pdf/ }))
  expect(created).toBeNull()
  await userEvent.click(within(picking).getByRole('button', { name: 'Read file' }))
  await waitFor(() => expect(created).not.toBeNull())
  expect(created).toMatchObject({
    source_kind: 'syllabus',
    target: { kind: 'course', course_id: 'c1' },
    file_item_ids: ['f1'],
    upload_ids: [],
    source_meta: { only: 'course_info' },
  })
  // The reading started here ends while the user watches: its review opens by itself.
  await userEvent.click(await screen.findByRole('checkbox', { name: /website/i }))
  await userEvent.click(screen.getByRole('button', { name: 'Apply' }))
  await waitFor(() => expect(onApplied).toHaveBeenCalled())
  expect(commit).toHaveBeenCalledWith({})
})

test('a proposed change to planned terms reads as the year-long switch, not a number', async () => {
  const patch = item({
    id: 'p1',
    type: 'course_patch',
    data: { course_id: 'c1', changes: { planned_terms: { old: 1, new: 2, apply: true } } },
  })
  expect(itemChanges(patch)).toEqual([{ field: 'Year-long', from: 'No', to: 'Yes' }])
})

test('opening the same import again resumes the one left unfinished', async () => {
  server.use(
    courses(),
    http.get(`${API}/programs/:programId/imports`, () =>
      HttpResponse.json({
        items: [
          // Another course's import, then this one's.
          {
            ...session({ id: 's2', target: { kind: 'course', course_id: 'c2' } }),
            items: undefined,
          },
          { ...session(), items: undefined },
        ],
        next_cursor: null,
      }),
    ),
    http.get(`${API}/imports/s1`, () => HttpResponse.json(session())),
  )
  renderWithRouter(
    <ImportDialog
      request={{
        programId: 'p1',
        source: 'syllabus',
        target: { kind: 'course', course_id: 'c1' },
        mode: 'direct',
      }}
      onClose={() => {}}
    />,
  )
  // Straight to its review, not the file picker.
  expect(await screen.findByDisplayValue('Final exam')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Read' })).toBeNull()
})

test('a reading the provider refused points to its settings, retrying stays possible', async () => {
  server.use(
    ...upload(),
    http.post(`${API}/programs/p1/imports`, () =>
      HttpResponse.json(session({ status: 'failed', error_code: 'ai.invalid_key', items: [] })),
    ),
  )
  const { router } = renderWithRouter(
    <ImportDialog request={icsRequest('syllabus')} onClose={() => {}} />,
  )
  await screen.findByRole('button', { name: 'Read' })
  await pickFile('a.pdf')
  await userEvent.click(screen.getByRole('button', { name: 'Read' }))
  expect(await screen.findByText('DeepSeek: Key rejected')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()
  await userEvent.click(screen.getByRole('button', { name: 'Check provider' }))
  // That provider's edit dialog opens from the settings link.
  expect(router.state.location.search).toEqual({ settings: 'account/ai-models', item: 'pv1' })
})

test("on a phone an import's link says to review it on a computer (M17)", async () => {
  const ImportPhoneHost = importPhoneHost(ImportNotice)
  // No request for the session: the review needs a computer.
  const { router } = renderWithRouter(<ImportPhoneHost />, undefined, {
    path: '/p/$programId/today',
    at: '/p/p1/today?date=2026-11-28&import=s1',
  })
  const notice = await screen.findByRole('dialog', { name: 'Review this import on a computer' })
  await userEvent.click(within(notice).getByRole('button', { name: 'OK' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  // Closed, the link's parameter goes; the rest of the address stays.
  expect(router.state.location.href).toBe('/p/p1/today?date=2026-11-28')
})
