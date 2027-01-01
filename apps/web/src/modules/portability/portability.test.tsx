import { Blob as NodeBlob, File as NodeFile } from 'node:buffer'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { ModuleRegistry } from '@/app/registry'
import { SettingsSections } from '@/app/settings'
import { AuthContext, type AuthState } from '@/modules/auth/useAuth'
import { API, apiError, renderWithRouter, server, user } from '@/test-utils'
import manifest from './manifest'

beforeAll(async () => {
  // fetch is Node's (undici), which cannot send jsdom's FormData, Blob and File on Node 26;
  // these tests use Node's own, as a browser would use its own.
  const nativeFormData = (
    await new Response('a=1', {
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    }).formData()
  ).constructor
  vi.stubGlobal('FormData', nativeFormData)
  vi.stubGlobal('Blob', NodeBlob)
  vi.stubGlobal('File', NodeFile)
})
afterAll(() => {
  vi.unstubAllGlobals()
})

const job = (over: Record<string, unknown> = {}) => ({
  id: 'j1',
  kind: 'portability.export',
  status: 'running',
  progress: 10,
  step: 'collecting',
  step_current: null,
  step_total: null,
  result: null,
  error_code: null,
  error_params: null,
  attempts: 1,
  max_attempts: 3,
  cancel_requested: false,
  created_at: '2026-01-15T12:00:00Z',
  started_at: null,
  finished_at: null,
  ...over,
})

const exportRow = (over: Record<string, unknown> = {}) => ({
  id: 'e1',
  status: 'ready',
  include_files: false,
  size_bytes: 2048,
  job_id: 'j1',
  created_at: '2026-01-15T12:00:00Z',
  expires_at: '2026-01-16T12:00:00Z',
  ...over,
})

const preview = {
  exported_at: '2026-01-10T08:00:00Z',
  app_version: '0.1.0',
  include_files: false,
  files_bytes: 0,
  counts: { academics: { programs: 2, terms: 3, courses: 5, course_terms: 5 } },
  programs: [
    { id: 'p1', name: 'Engineering', term_count: 2, course_count: 4 },
    { id: 'p2', name: 'Minor', term_count: 1, course_count: 1 },
  ],
  quota_exceeded: false,
  unknown_modules: [],
}

const upload = (over: Record<string, unknown> = {}) => ({
  id: 'i1',
  status: 'uploaded',
  size_bytes: 1000,
  preview,
  report: null,
  error_code: null,
  job_id: null,
  created_at: '2026-01-15T12:00:00Z',
  expires_at: '2026-01-16T12:00:00Z',
  ...over,
})

function mount(group: 'data' | 'account' = 'data', signOut: AuthState['signOut'] = async () => {}) {
  server.use(
    http.post(`${API}/me/ui-state\\:get`, () => HttpResponse.json({ items: {} })),
    http.get(`${API}/account/reauth`, () => HttpResponse.json({ remaining_seconds: 600 })),
    http.put(`${API}/me/ui-state/:key`, () => HttpResponse.json({})),
    http.get(`${API}/storage/usage`, () =>
      HttpResponse.json({ used_bytes: 0, quota_bytes: 0, by_module: {} }),
    ),
    http.get(`${API}/files-usage/breakdown`, () =>
      HttpResponse.json({ by_course: [], by_type: [] }),
    ),
    http.get(`${API}/me/data-counts`, () => HttpResponse.json({ tables: {}, limits: {} })),
  )
  return renderWithRouter(
    <AuthContext.Provider value={{ user, isLoading: false, signOut }}>
      <ModuleRegistry value={[manifest]}>
        <SettingsSections level="account" group={group} />
      </ModuleRegistry>
    </AuthContext.Provider>,
  )
}

test('shows the quota used and what takes it; without a quota, only the bytes used', async () => {
  const MB = 1024 * 1024
  const storage = (quota: number) =>
    http.get(`${API}/storage/usage`, () =>
      HttpResponse.json({
        used_bytes: 25 * MB,
        quota_bytes: quota,
        by_module: { files: 22 * MB, agent: 3 * MB, imports: 0 },
      }),
    )
  const view = mount()
  server.use(
    http.get(`${API}/me/exports`, () => HttpResponse.json({ items: [] })),
    storage(50 * MB),
    http.get(`${API}/files-usage/breakdown`, () =>
      HttpResponse.json({
        by_course: [
          {
            course_id: 'c1',
            program_id: 'p1',
            program_name: 'Math',
            name: 'MAT237',
            color: 'subject-1',
            files: 4,
            bytes: 22 * MB,
          },
        ],
        by_type: [{ type: 'pdf', files: 4, bytes: 22 * MB }],
      }),
    ),
    http.get(`${API}/me/data-counts`, () =>
      HttpResponse.json({
        tables: { agent_attachments: 2, academics_courses: 7, agent_memories: 3 },
        limits: { agent_memories: 60 },
      }),
    ),
  )

  expect(await screen.findByText('25 MB used of 50 MB')).toBeInTheDocument()
  expect(screen.getByText('Free')).toBeInTheDocument()
  const table = await screen.findByRole('table')
  const [, course, sem] = within(table).getAllByRole('row')
  expect(course).toHaveTextContent(/^MAT2374.*22 MB$/)
  expect(sem).toHaveTextContent(/^Sem attachments2.*3 MB$/)
  await userEvent.click(screen.getByRole('button', { name: 'By type' }))
  expect(within(table).getAllByRole('row')[1]).toHaveTextContent(/^PDF4/)
  expect(await screen.findByText(/Courses 7/)).toBeInTheDocument()
  expect(screen.getByText(/Memories 3 \/ 60/)).toBeInTheDocument()

  view.unmount()
  mount()
  server.use(storage(0))
  expect(await screen.findByText('25 MB used, no storage limit')).toBeInTheDocument()
  expect(screen.queryByText('Free')).not.toBeInTheDocument()
})

test('starts an export and offers the finished file for download', async () => {
  let exports: unknown[] = []
  const started = vi.fn<(body: unknown) => void>()
  server.use(
    http.get(`${API}/me/exports`, () => HttpResponse.json({ items: exports })),
    http.post(`${API}/me/exports`, async ({ request }) => {
      started(await request.json())
      exports = [exportRow()]
      return HttpResponse.json(exportRow({ status: 'pending' }))
    }),
    http.get(`${API}/me/imports/:id`, () => HttpResponse.json(upload())),
    http.get(`${API}/jobs/:id`, () => HttpResponse.json(job({ status: 'succeeded' }))),
  )
  mount()

  // Offered with nothing stored too: an LMS file's text is packed all the same.
  await userEvent.click(await screen.findByRole('switch', { name: 'Include files' }))
  await userEvent.click(screen.getByRole('button', { name: 'Export' }))
  expect(started).toHaveBeenCalledWith({ include_files: true })
  const download = await screen.findByRole('button', { name: 'Download' })
  expect(download).toHaveAttribute('href', `${API}/me/exports/e1/download`)
})

test('previews an uploaded backup and asks for the sentence before replacing', async () => {
  const startBodies: unknown[] = []
  server.use(
    http.get(`${API}/me/exports`, () => HttpResponse.json({ items: [] })),
    http.post(`${API}/me/imports`, () => HttpResponse.json(upload())),
    http.get(`${API}/me/imports/:id`, () => HttpResponse.json(upload())),
    http.post(`${API}/me/imports/:id\\:start`, async ({ request }) => {
      startBodies.push(await request.json())
      return HttpResponse.json(upload({ status: 'importing', job_id: 'j2' }))
    }),
    http.get(`${API}/jobs/:id`, () =>
      HttpResponse.json(job({ id: 'j2', kind: 'portability.import', step: 'importing' })),
    ),
  )
  mount()

  const input = await screen.findByLabelText('Drop a backup file here, or choose one', {
    selector: 'input',
  })
  await userEvent.upload(input, new File(['zip'], 'backup.zip', { type: 'application/zip' }))

  expect(await screen.findByText('Engineering')).toBeInTheDocument()
  expect(screen.getByText('2 terms · 4 courses')).toBeInTheDocument()
  // Entities without a label (course_terms) are not listed.
  expect(screen.queryByText(/course_terms/)).not.toBeInTheDocument()

  await userEvent.click(screen.getByRole('checkbox', { name: 'Minor' }))
  // Merging starts at once; replacing says so on its button and asks first.
  expect(screen.getByRole('button', { name: 'Restore' })).toBeEnabled()
  await userEvent.click(screen.getByRole('button', { name: 'Replace' }))
  await userEvent.click(screen.getByRole('button', { name: 'Replace all data…' }))

  const dialog = await screen.findByRole('alertdialog')
  const confirm = within(dialog).getByRole('button', { name: 'Replace' })
  expect(confirm).toBeDisabled()
  await userEvent.type(within(dialog).getByRole('textbox'), 'replace my data')
  await userEvent.click(confirm)

  await waitFor(() => expect(startBodies).toHaveLength(1))
  expect(startBodies[0]).toEqual({
    mode: 'replace',
    program_ids: ['p1'],
    include_preferences: false,
    confirmation: 'replace my data',
  })
})

test('asks for a password before exporting API keys and LMS sign-ins', async () => {
  const bodies: unknown[] = []
  server.use(
    http.get(`${API}/me/exports`, () => HttpResponse.json({ items: [] })),
    http.post(`${API}/me/exports`, async ({ request }) => {
      bodies.push(await request.json())
      await answered
      return HttpResponse.json(exportRow({ status: 'pending', include_credentials: true }))
    }),
  )
  let answer = () => {}
  const answered = new Promise<void>((resolve) => (answer = resolve))
  mount()
  await userEvent.click(
    await screen.findByRole('switch', { name: 'Include API keys and LMS sign-ins' }),
  )
  await userEvent.click(screen.getByRole('button', { name: 'Export' }))
  const dialog = await screen.findByRole('dialog')
  const send = within(dialog).getByRole('button', { name: 'Export' })
  await userEvent.type(within(dialog).getByLabelText('Password'), 'violet-harbour-42')
  await userEvent.type(within(dialog).getByLabelText('Confirm password'), 'violet-harbour-4')
  expect(send).toBeDisabled()
  await userEvent.type(within(dialog).getByLabelText('Confirm password'), '2')
  expect(bodies).toEqual([])
  await userEvent.click(send)
  // The export is on its way: closing now would not stop it.
  expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled()
  await userEvent.keyboard('{Escape}')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
  expect(dialog).toBeVisible()
  answer()

  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(bodies).toEqual([{ include_files: false, credentials_password: 'violet-harbour-42' }])
})

test('restores API keys and LMS sign-ins with the backup password, and says when it is wrong', async () => {
  const withKeys = upload({ preview: { ...preview, include_credentials: true } })
  const bodies: { credentials_password?: string }[] = []
  server.use(
    http.get(`${API}/me/exports`, () => HttpResponse.json({ items: [] })),
    http.post(`${API}/me/imports`, () => HttpResponse.json(withKeys)),
    http.get(`${API}/me/imports/:id`, () => HttpResponse.json(withKeys)),
    http.post(`${API}/me/imports/:id\\:start`, async ({ request }) => {
      const body = (await request.json()) as { credentials_password?: string }
      bodies.push(body)
      if (body.credentials_password !== 'right') {
        const { status, body: refused } = apiError('portability.wrong_password', 400)
        return HttpResponse.json(refused, { status })
      }
      return HttpResponse.json({ ...withKeys, status: 'importing', job_id: 'j2' })
    }),
    http.get(`${API}/jobs/:id`, () =>
      HttpResponse.json(job({ id: 'j2', kind: 'portability.import', step: 'importing' })),
    ),
  )
  mount()
  const input = await screen.findByLabelText('Drop a backup file here, or choose one', {
    selector: 'input',
  })
  await userEvent.upload(input, new File(['zip'], 'backup.zip', { type: 'application/zip' }))

  const password = await screen.findByLabelText('API keys and LMS sign-ins')
  await userEvent.type(password, 'wrong')
  await userEvent.click(screen.getByRole('button', { name: 'Restore' }))
  await waitFor(() => expect(password).toBeInvalid())
  expect(password).toHaveAccessibleDescription(/Wrong password/)
  expect(password).toHaveFocus()

  // Replacing: back at the password, and the sentence is asked for again.
  await userEvent.click(screen.getByRole('button', { name: 'Replace' }))
  await userEvent.click(screen.getByRole('button', { name: 'Replace all data…' }))
  const sentence = within(await screen.findByRole('alertdialog')).getByRole('textbox')
  await userEvent.type(sentence, 'replace my data')
  await userEvent.click(
    within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Replace' }),
  )
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
  await waitFor(() => expect(password).toHaveFocus())
  await userEvent.click(screen.getByRole('button', { name: 'Replace all data…' }))
  const again = await screen.findByRole('alertdialog')
  expect(within(again).getByRole('button', { name: 'Replace' })).toBeDisabled()
  await userEvent.click(within(again).getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
  await userEvent.click(screen.getByRole('button', { name: 'Merge' }))

  await userEvent.clear(password)
  await userEvent.type(password, 'right')
  expect(password).toBeValid()
  await userEvent.click(screen.getByRole('button', { name: 'Restore' }))
  await waitFor(() => expect(bodies.at(-1)?.credentials_password).toBe('right'))
})

/** Drops a file, whose preview is then read with `answer`. */
async function uploadBackup(answer: () => Response) {
  server.use(
    http.get(`${API}/me/exports`, () => HttpResponse.json({ items: [] })),
    http.post(`${API}/me/imports`, () => HttpResponse.json(upload())),
    http.get(`${API}/me/imports/:id`, answer),
  )
  mount()
  const input = await screen.findByLabelText('Drop a backup file here, or choose one', {
    selector: 'input',
  })
  await userEvent.upload(input, new File(['zip'], 'backup.zip', { type: 'application/zip' }))
}

const refused = (code: string, status: number) =>
  HttpResponse.json(apiError(code, status).body, { status })

test('keeps an uploaded backup whose preview failed to load, and retries', async () => {
  let fail = true
  await uploadBackup(() => (fail ? refused('common.internal', 500) : HttpResponse.json(upload())))
  const retry = await screen.findByRole('button', { name: 'Retry' })
  fail = false
  await userEvent.click(retry)
  expect(await screen.findByText('Engineering')).toBeInTheDocument()
})

test('goes back to the drop zone when the uploaded backup is gone', async () => {
  const read = vi.fn<() => void>()
  await uploadBackup(() => {
    read()
    return refused('common.not_found', 404)
  })
  await waitFor(() => expect(read).toHaveBeenCalled())
  expect(
    await screen.findByLabelText('Drop a backup file here, or choose one', { selector: 'input' }),
  ).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
})

test('shows why a backup was refused', async () => {
  server.use(
    http.get(`${API}/me/exports`, () => HttpResponse.json({ items: [] })),
    http.post(`${API}/me/imports`, () => {
      const { status, body } = apiError('portability.legacy_backup', 400)
      return HttpResponse.json(body, { status })
    }),
  )
  mount()
  const input = await screen.findByLabelText('Drop a backup file here, or choose one', {
    selector: 'input',
  })
  await userEvent.upload(input, new File(['{}'], 'old.json', { type: 'application/json' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('backup from the old Semestra')
})

test('deletes the account after the sentence and the tick, then leaves', async () => {
  const signOut = vi.fn<AuthState['signOut']>(async () => {})
  let attempts = 0
  const bodies: unknown[] = []
  server.use(
    http.get(`${API}/me/exports`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/auth/config`, () => HttpResponse.json({ google_client_id: null })),
    http.post(`${API}/account/reauth/password`, () =>
      HttpResponse.json({ remaining_seconds: 600 }),
    ),
    http.post(`${API}/me\\:delete`, async ({ request }) => {
      bodies.push(await request.json())
      attempts += 1
      if (attempts === 1) {
        const { status, body } = apiError('auth.reauth_required', 403)
        return HttpResponse.json(body, { status })
      }
      return HttpResponse.json(job({ kind: 'portability.account_delete' }))
    }),
  )
  mount('account', signOut)

  await userEvent.click(await screen.findByRole('button', { name: 'Delete account' }))
  const dialog = await screen.findByRole('alertdialog')
  const confirm = within(dialog).getByRole('button', { name: 'Delete account' })
  await userEvent.type(within(dialog).getByRole('textbox'), 'delete my account')
  expect(confirm).toBeDisabled()
  await userEvent.click(within(dialog).getByRole('checkbox'))
  await userEvent.click(confirm)

  // The last sign-in is too old: confirming with the password sends the deletion again.
  const password = await within(dialog).findByLabelText('Password')
  await userEvent.type(password, 'secret{Enter}')

  await waitFor(() =>
    expect(signOut).toHaveBeenCalledWith({ to: '/account-deleted', flush: false }),
  )
  expect(bodies[1]).toEqual({ confirmation: 'delete my account', acknowledged: true })
})
