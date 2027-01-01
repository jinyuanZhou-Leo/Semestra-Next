import type {
  Connection,
  CourseLink,
  CourseOverview,
  ExternalCourse,
  ImportSessionDetail,
} from '@semestra/api-client'
import type { DesktopBridge } from '@semestra/desktop-bridge'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { delay, http, HttpResponse } from 'msw'
import { useState } from 'react'
import { expect, onTestFinished, test, vi } from 'vitest'
import { API, apiError, renderWithRouter, server } from '@/test-utils'
import { countRenders, whenIdle } from '@/test-render-count'
import { installApp, removeApp } from '@/modules/desktop/test-app'
import AnnouncementsCard from './cards/AnnouncementsCard'
import CourseLinks from './components/CourseLinks'
import CourseInfoCard from '@/modules/academics/cards/CourseInfoCard'
import {
  academicsHandlers,
  course as academicsCourse,
  defaultWorld,
} from '@/modules/academics/test-data'
import { groupByTerm } from './external'
import { AssignmentPicker } from './import/AssignmentPicker'
import { CoursePicker } from './import/CoursePicker'
import { SyllabusPicker } from './import/SyllabusPicker'
import { ConnectionStatus, ConnectionsSection } from './settings/ConnectionsSection'
import { CourseLmsSection } from './settings/CourseLmsSection'
import { pickerGroups } from './settings/LinkCourseDialog'
import { ProgramCoursesSection } from './settings/ProgramCoursesSection'
import { ProgramLmsSection } from './settings/ProgramLmsSection'
import { CourseMaterialsSection, MaterialsSection } from './settings/MaterialsSection'
import { TermStep } from '@/modules/academics/onboarding/steps'
import ConnectLmsStep from './onboarding/ConnectLmsStep'

const PROVIDERS = {
  items: [
    {
      kind: 'canvas',
      display_name: 'Canvas',
      features: ['courses', 'assignments'],
      config_schema: {},
      credentials_schema: {},
      sign_in: false,
    },
  ],
}

function connection(overrides: Partial<Connection> = {}): Connection {
  return {
    id: 'k1',
    provider: 'canvas',
    display_name: 'U of T Quercus',
    config: { base_url: 'https://q.utoronto.ca' },
    credentials_hint: { access_token: '7~ab…xy' },
    has_credentials: true,
    account_name: 'Ada Student',
    status: 'connected',
    last_checked_at: '2026-09-01T10:00:00Z',
    last_error_code: null,
    program_ids: [],
    link_count: 0,
    created_at: '2026-09-01T10:00:00Z',
    updated_at: '2026-09-01T10:00:00Z',
    ...overrides,
  }
}

function link(overrides: Partial<CourseLink> = {}): CourseLink {
  return {
    id: 'l1',
    course_id: 'c1',
    program_id: 'p1',
    connection_id: 'k1',
    provider: 'canvas',
    external_course_id: '101',
    features: ['announcements', 'assignments', 'mark_read'],
    external_code: 'APS105H1',
    external_name: 'Computer Fundamentals',
    external_term: '2026 Fall',
    web_url: 'https://q.utoronto.ca/courses/101',
    sync_enabled: true,
    synced_at: '2026-09-02T10:00:00Z',
    sync_state: 'ok',
    created_at: '2026-09-01T10:00:00Z',
    ...overrides,
  }
}

function external(
  overrides: Partial<ExternalCourse> & Pick<ExternalCourse, 'external_id' | 'name'>,
) {
  return {
    code: null,
    term: '2026 Fall',
    is_current: true,
    linked_course_id: null,
    linked_course_name: null,
    matching_course_ids: [],
    suggested_course_id: null,
    ...overrides,
  } as ExternalCourse
}

test('adding a connection sends the form; a rejected token shows and saves nothing', async () => {
  const created = vi.fn<(body: unknown) => void>()
  let saved: Connection[] = []
  server.use(
    http.get(`${API}/lms/providers`, () => HttpResponse.json(PROVIDERS)),
    http.get(`${API}/lms/connections`, () => HttpResponse.json({ items: saved })),
    http.post(`${API}/lms/connections`, async ({ request }) => {
      const body = (await request.json()) as { credentials: { access_token: string } }
      created(body)
      if (body.credentials.access_token === 'wrong-token') {
        const { status, body: error } = apiError('lms.invalid_credentials', 400)
        return HttpResponse.json(error, { status })
      }
      saved = [connection()]
      return HttpResponse.json(saved[0])
    }),
    ...materialsHandlers(),
  )
  // The form's code loads on demand; the first import of it in a cold test worker can take longer
  // than a query waits (CI, 2026-12-07), so it is imported up front.
  await import('./providers/CanvasForm')
  renderWithRouter(<ConnectionsSection />)
  await userEvent.click(await screen.findByRole('button', { name: 'Add account' }))
  const dialog = await screen.findByRole('dialog')
  // With one platform there is nothing to pick: the dialog opens on its form (M09 §7.1).
  expect(await within(dialog).findByText('Add Canvas account')).toBeInTheDocument()
  expect(within(dialog).queryByRole('button', { name: 'Back' })).toBeNull()
  // The form's code loads after the dialog opens (a spinner meanwhile): wait for it.
  const save = await within(dialog).findByRole('button', { name: 'Check and save' })
  expect(save).toBeDisabled()
  // Copied from a page inside Canvas.
  await userEvent.type(
    within(dialog).getByLabelText('Canvas address'),
    'https://q.utoronto.ca/calendar?include=1#view_name=month',
  )
  // The steps to make a token stay in view; the first links to the school's settings.
  expect(
    within(dialog).getByRole('link', { name: 'In Canvas, open Account → Settings' }),
  ).toHaveAttribute('href', 'https://q.utoronto.ca/profile/settings')
  await userEvent.type(within(dialog).getByLabelText('Access token'), 'wrong-token')
  await userEvent.click(save)
  // The error is the token's: it shows there, not under the address.
  expect(await within(dialog).findByText("The LMS credentials aren't valid")).toBeInTheDocument()
  expect(within(dialog).getByLabelText('Access token')).toBeInvalid()
  expect(within(dialog).getByLabelText('Canvas address')).toBeValid()

  await userEvent.clear(within(dialog).getByLabelText('Access token'))
  await userEvent.type(within(dialog).getByLabelText('Access token'), '7~abcdefghxy')
  await userEvent.click(save)
  // Saved: the dialog closes; how materials come in is each Program's setting.
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(created).toHaveBeenLastCalledWith({
    provider: 'canvas',
    display_name: null,
    config: { base_url: 'https://q.utoronto.ca' },
    credentials: { access_token: '7~abcdefghxy' },
  })
  expect(await screen.findByText('U of T Quercus')).toBeInTheDocument()
  expect(screen.getByText('q.utoronto.ca')).toBeInTheDocument()
  expect(screen.queryByText(/abcdefgh/)).toBeNull()
})

test('school-page sign-in links to Canvas and pastes the callback address', async () => {
  const created = vi.fn<(body: unknown) => void>()
  let saved: Connection[] = []
  server.use(
    http.get(`${API}/lms/providers`, () =>
      HttpResponse.json({ items: [{ ...PROVIDERS.items[0], sign_in: true }] }),
    ),
    http.get(`${API}/lms/connections`, () => HttpResponse.json({ items: saved })),
    http.post(`${API}/lms/connections:sign-in`, async ({ request }) => {
      const body = (await request.json()) as { config: { base_url: string } }
      expect(body.config.base_url).toBe('https://q.utoronto.ca')
      return HttpResponse.json({
        authorize_url: 'https://q.utoronto.ca/login/oauth2/auth?client_id=1',
      })
    }),
    http.post(`${API}/lms/connections`, async ({ request }) => {
      const body = await request.json()
      created(body)
      saved = [connection({ credentials_hint: { method: 'sign_in' } })]
      return HttpResponse.json(saved[0])
    }),
    ...materialsHandlers(),
  )
  renderWithRouter(<ConnectionsSection />)
  await userEvent.click(await screen.findByRole('button', { name: 'Add account' }))
  const dialog = await screen.findByRole('dialog')
  await userEvent.click(await within(dialog).findByRole('button', { name: /School account/ }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'I understand, continue' }))
  // Copied from a page inside Canvas.
  await userEvent.type(
    within(dialog).getByLabelText('Canvas address'),
    'https://q.utoronto.ca/calendar?include=1#view_name=month',
  )
  await userEvent.click(within(dialog).getByRole('button', { name: 'Continue' }))
  const login = await within(dialog).findByRole('button', { name: 'Open Canvas sign-in' })
  expect(login).toHaveAttribute('href', 'https://q.utoronto.ca/login/oauth2/auth?client_id=1')
  expect(login).toHaveAttribute('target', '_blank')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Continue' }))
  expect(within(dialog).getByRole('button', { name: 'Check and save' })).toBeDisabled()
  await userEvent.type(
    within(dialog).getByLabelText('Address after sign-in'),
    'https://sso.canvaslms.com/canvas/login?code=abc',
  )
  await userEvent.click(within(dialog).getByRole('button', { name: 'Check and save' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(created).toHaveBeenCalledWith({
    provider: 'canvas',
    display_name: null,
    config: { base_url: 'https://q.utoronto.ca' },
    sign_in: 'https://sso.canvaslms.com/canvas/login?code=abc',
  })
})

test('in the desktop app a token is made by signing in, unless the school refuses', async () => {
  const created = vi.fn<(body: unknown) => void>()
  server.use(
    http.get(`${API}/lms/providers`, () => HttpResponse.json(PROVIDERS)),
    http.get(`${API}/lms/connections`, () => HttpResponse.json({ items: [] })),
    http.post(`${API}/lms/connections`, async ({ request }) => {
      created(await request.json())
      return HttpResponse.json(connection())
    }),
    ...materialsHandlers(),
  )
  const answers = [
    { status: 401, body: '{}' },
    {
      status: 200,
      body: 'while(1);{"visible_token":"7~madeformexy","expires_at":"2027-03-01T00:00:00Z"}',
    },
  ]
  const signIn = vi.fn<NonNullable<DesktopBridge['signIn']>>(async () => answers.shift()!)
  Object.assign(installApp().bridge, { signIn })
  onTestFinished(removeApp)
  await import('./providers/CanvasForm')
  renderWithRouter(<ConnectionsSection />)
  await userEvent.click(await screen.findByRole('button', { name: 'Add account' }))
  const dialog = await screen.findByRole('dialog')
  await userEvent.type(await within(dialog).findByLabelText('Canvas address'), 'q.utoronto.ca')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Sign in to Canvas' }))
  expect(
    await within(dialog).findByText("Your school doesn't allow creating access tokens"),
  ).toBeInTheDocument()
  // Signed in, it is saved at once: the token exists on Canvas now.
  await userEvent.click(within(dialog).getByRole('button', { name: 'Sign in to Canvas' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(signIn).toHaveBeenLastCalledWith(
    expect.objectContaining({
      url: 'https://q.utoronto.ca/login',
      check: '/api/v1/users/self',
    }),
  )
  expect(created).toHaveBeenCalledWith(
    expect.objectContaining({
      config: { base_url: 'https://q.utoronto.ca' },
      credentials: {
        access_token: '7~madeformexy',
        expires_at: '2027-03-01T00:00:00Z',
        issued: 'window',
      },
    }),
  )
})

test('closing the dialog during a sign-in closes its window and saves nothing', async () => {
  const created = vi.fn<() => void>()
  server.use(
    http.get(`${API}/lms/providers`, () => HttpResponse.json(PROVIDERS)),
    http.get(`${API}/lms/connections`, () => HttpResponse.json({ items: [] })),
    http.post(`${API}/lms/connections`, () => {
      created()
      return HttpResponse.json(connection())
    }),
    ...materialsHandlers(),
  )
  let answer: (result: null) => void = () => undefined
  const signIn = vi.fn<NonNullable<DesktopBridge['signIn']>>(
    () => new Promise((resolve) => (answer = resolve)),
  )
  // The app's window answers null once it is closed.
  const cancelSignIn = vi.fn<NonNullable<DesktopBridge['cancelSignIn']>>(async () => answer(null))
  Object.assign(installApp().bridge, { signIn, cancelSignIn })
  onTestFinished(removeApp)
  await import('./providers/CanvasForm')
  renderWithRouter(<ConnectionsSection />)
  await userEvent.click(await screen.findByRole('button', { name: 'Add account' }))
  const dialog = await screen.findByRole('dialog')
  const address = await within(dialog).findByLabelText('Canvas address')
  await userEvent.type(address, 'q.utoronto.ca')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Sign in to Canvas' }))
  // The address a token is being made for can't change under it.
  expect(address).toBeDisabled()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(cancelSignIn).toHaveBeenCalled())
  await whenIdle()
  expect(created).not.toHaveBeenCalled()
})

test('a sign-in that ends elsewhere or nowhere says so, and an ending one can be renewed', async () => {
  const soon = new Date(Date.now() + 3 * 86_400_000).toISOString()
  server.use(
    http.get(`${API}/lms/providers`, () => HttpResponse.json(PROVIDERS)),
    http.get(`${API}/lms/connections`, () =>
      HttpResponse.json({
        items: [
          connection({ display_name: 'Ending', credentials_hint: { expires_at: soon } }),
          // Refused for another reason: that is said, not when it ends.
          connection({
            id: 'k2',
            display_name: 'Refused',
            status: 'error',
            last_error_code: 'lms.invalid_credentials',
            credentials_hint: { expires_at: soon },
          }),
        ],
      }),
    ),
    ...materialsHandlers(),
  )
  const answers = [{ unreachable: true as const }, { movedTo: 'https://canvas.example.org' }]
  const signIn = vi.fn<NonNullable<DesktopBridge['signIn']>>(async () => answers.shift()!)
  Object.assign(installApp().bridge, { signIn })
  onTestFinished(removeApp)
  await import('./providers/CanvasForm')
  renderWithRouter(<ConnectionsSection />)
  expect(await screen.findByText('Sign-in expires in 3 days')).toBeInTheDocument()
  // Refused credentials need signing in too.
  const renew = screen.getAllByRole('button', { name: 'Sign in again' })
  expect(renew).toHaveLength(2)
  await userEvent.click(renew[0]!)
  const dialog = await screen.findByRole('dialog')
  const address = await within(dialog).findByLabelText('Canvas address')
  // An address copied from inside Canvas opens the site's own sign-in.
  await userEvent.clear(address)
  await userEvent.type(address, 'q.utoronto.ca/courses/123')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Sign in to Canvas' }))
  expect(await within(dialog).findByText(/Couldn't open this address/)).toBeInTheDocument()
  expect(signIn).toHaveBeenLastCalledWith(
    expect.objectContaining({ url: 'https://q.utoronto.ca/login' }),
  )
  await userEvent.click(within(dialog).getByRole('button', { name: 'Sign in to Canvas' }))
  await waitFor(() => expect(address).toHaveValue('https://canvas.example.org'))
})

test('a connection that works asks for nothing, one that cannot be reached can be retried', async () => {
  const checked = vi.fn<(body: unknown) => void>()
  server.use(
    http.get(`${API}/lms/providers`, () => HttpResponse.json(PROVIDERS)),
    http.get(`${API}/lms/connections`, () =>
      HttpResponse.json({
        items: [
          connection({ display_name: 'Fine' }),
          connection({ id: 'k2', display_name: 'Away', last_error_code: 'lms.unreachable' }),
        ],
      }),
    ),
    http.post(`${API}/lms/connections:validate`, async ({ request }) => {
      checked(await request.json())
      return HttpResponse.json({ ok: true })
    }),
    ...materialsHandlers(),
  )
  renderWithRouter(<ConnectionsSection />)
  expect(await screen.findByText(/^Connected · Checked/)).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(checked).toHaveBeenCalledWith({ connection_id: 'k2' }))
  expect(screen.queryByRole('button', { name: 'Sign in again' })).toBeNull()
})

test('a wrong address is edited, and both places say the same about one connection', async () => {
  const soon = new Date(Date.now() + 2 * 86_400_000).toISOString()
  // Unreachable last time and about to run out: what the user can do comes first.
  const both = connection({
    display_name: 'Both',
    last_error_code: 'lms.unreachable',
    credentials_hint: { expires_at: soon },
  })
  server.use(
    http.get(`${API}/lms/providers`, () => HttpResponse.json(PROVIDERS)),
    http.get(`${API}/lms/connections`, () =>
      HttpResponse.json({
        items: [
          both,
          connection({
            id: 'k2',
            display_name: 'Typo',
            status: 'error',
            last_error_code: 'lms.invalid_config',
          }),
        ],
      }),
    ),
    ...materialsHandlers(),
  )
  await import('./providers/CanvasForm')
  renderWithRouter(
    <>
      <ConnectionsSection />
      <div data-testid="elsewhere">
        <ConnectionStatus connection={both} />
      </div>
    </>,
  )
  // Without a sign-in window a pasted token is replaced, not signed in with.
  expect(await screen.findByRole('button', { name: 'Reconnect' })).toBeInTheDocument()
  expect(screen.getAllByText('Sign-in expires in 2 days')).toHaveLength(2)
  expect(
    within(screen.getByTestId('elsewhere')).getByText('Sign-in expires in 2 days'),
  ).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
  expect(await screen.findByRole('dialog')).toBeInTheDocument()
})

test('in the desktop app the school sign-in takes the address back itself', async () => {
  const created = vi.fn<(body: unknown) => void>()
  server.use(
    http.get(`${API}/lms/providers`, () =>
      HttpResponse.json({ items: [{ ...PROVIDERS.items[0], sign_in: true }] }),
    ),
    http.get(`${API}/lms/connections`, () => HttpResponse.json({ items: [] })),
    http.post(`${API}/lms/connections:sign-in`, () =>
      HttpResponse.json({
        authorize_url:
          'https://q.utoronto.ca/login/oauth2/auth?redirect_uri=https%3A%2F%2Fsso.example%2Fback',
      }),
    ),
    http.post(`${API}/lms/connections`, async ({ request }) => {
      created(await request.json())
      return HttpResponse.json(connection({ credentials_hint: { method: 'sign_in' } }))
    }),
    ...materialsHandlers(),
  )
  const signIn = vi.fn<NonNullable<DesktopBridge['signIn']>>(async () => ({
    url: 'https://sso.example/back?code=abc',
  }))
  Object.assign(installApp().bridge, { signIn })
  onTestFinished(removeApp)
  await import('./providers/CanvasForm')
  renderWithRouter(<ConnectionsSection />)
  await userEvent.click(await screen.findByRole('button', { name: 'Add account' }))
  const dialog = await screen.findByRole('dialog')
  await userEvent.click(await within(dialog).findByRole('button', { name: /School account/ }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'I understand, continue' }))
  await userEvent.type(within(dialog).getByLabelText('Canvas address'), 'q.utoronto.ca')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Sign in to Canvas' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(signIn).toHaveBeenCalledWith({
    url: expect.stringContaining('/login/oauth2/auth'),
    redirect: 'https://sso.example/back?',
  })
  expect(created).toHaveBeenCalledWith(
    expect.objectContaining({ sign_in: 'https://sso.example/back?code=abc' }),
  )
})

test('school sign-in errors mark the field they are about', async () => {
  const refused = (code: string) => {
    const { status, body } = apiError(code, 422)
    return HttpResponse.json(body, { status })
  }
  let startError = true
  server.use(
    http.get(`${API}/lms/providers`, () =>
      HttpResponse.json({ items: [{ ...PROVIDERS.items[0], sign_in: true }] }),
    ),
    http.get(`${API}/lms/connections`, () => HttpResponse.json({ items: [] })),
    http.post(`${API}/lms/connections:sign-in`, () =>
      startError
        ? refused('lms.sign_in_https_required')
        : HttpResponse.json({ authorize_url: 'https://q.utoronto.ca/login/oauth2/auth' }),
    ),
    http.post(`${API}/lms/connections`, () => refused('lms.sign_in_failed')),
  )
  renderWithRouter(<ConnectionsSection />)
  await userEvent.click(await screen.findByRole('button', { name: 'Add account' }))
  const dialog = await screen.findByRole('dialog')
  await userEvent.click(within(dialog).getByRole('button', { name: /School account/ }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'I understand, continue' }))
  const address = within(dialog).getByLabelText('Canvas address')
  await userEvent.type(address, 'http://q.utoronto.ca')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Continue' }))
  expect(
    await within(dialog).findByText('School sign-in needs an https:// address'),
  ).toBeInTheDocument()
  expect(address).toHaveAttribute('aria-invalid', 'true')

  startError = false
  await userEvent.clear(address)
  await userEvent.type(address, 'q.utoronto.ca')
  expect(address).not.toHaveAttribute('aria-invalid')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Continue' }))
  await within(dialog).findByRole('button', { name: 'Open Canvas sign-in' })
  await userEvent.click(within(dialog).getByRole('button', { name: 'Continue' }))
  const pasted = within(dialog).getByLabelText('Address after sign-in')
  await userEvent.type(pasted, 'https://sso.canvaslms.com/canvas/login?code=old')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Check and save' }))
  await waitFor(() => expect(pasted).toHaveAttribute('aria-invalid', 'true'))
  expect(pasted).toHaveAccessibleDescription(/sign-in address couldn't be used/)
})

test('platforms the frontend has no form for are not offered', async () => {
  server.use(
    http.get(`${API}/lms/providers`, () =>
      HttpResponse.json({
        items: [
          ...PROVIDERS.items,
          { ...PROVIDERS.items[0], kind: 'moodle', display_name: 'Moodle' },
        ],
      }),
    ),
    http.get(`${API}/lms/connections`, () => HttpResponse.json({ items: [] })),
  )
  renderWithRouter(<ConnectionsSection />)
  await userEvent.click(await screen.findByRole('button', { name: 'Add account' }))
  const dialog = await screen.findByRole('dialog')
  // Moodle has no form here, so Canvas is the only platform and its form opens directly.
  expect(await within(dialog).findByText('Add Canvas account')).toBeInTheDocument()
  expect(within(dialog).queryByText(/Moodle/)).toBeNull()
})

test('without an offered platform the first step says so instead of staying blank', async () => {
  server.use(
    http.get(`${API}/lms/providers`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/lms/connections`, () => HttpResponse.json({ items: [] })),
  )
  renderWithRouter(<ConnectionsSection />)
  await userEvent.click(await screen.findByRole('button', { name: 'Add account' }))
  const dialog = await screen.findByRole('dialog')
  expect(await within(dialog).findByText('No LMS available')).toBeInTheDocument()
})

test('a failed check that keeps the connection usable still shows on its row', async () => {
  server.use(
    http.get(`${API}/lms/providers`, () => HttpResponse.json(PROVIDERS)),
    http.get(`${API}/lms/connections`, () =>
      HttpResponse.json({ items: [connection({ last_error_code: 'lms.unreachable' })] }),
    ),
  )
  renderWithRouter(<ConnectionsSection />)
  // A short label under the name; the sentence is on hover.
  await userEvent.hover(await screen.findByText(/^Unreachable · last checked/))
  expect(await screen.findByText("The LMS can't be reached right now")).toBeInTheDocument()
  expect(screen.queryByText(/^Connected/)).not.toBeInTheDocument()
})

test('deleting a connection in use says what it unlinks and detaches everything', async () => {
  const removed = vi.fn<(url: string) => void>()
  server.use(
    http.get(`${API}/lms/providers`, () => HttpResponse.json(PROVIDERS)),
    http.get(`${API}/lms/connections`, () =>
      HttpResponse.json({ items: [connection({ program_ids: ['p1'], link_count: 3 })] }),
    ),
    http.delete(`${API}/lms/connections/k1`, ({ request }) => {
      removed(request.url)
      return HttpResponse.json({ id: 'k1', unbound_programs: 1, unlinked_courses: 3 })
    }),
  )
  renderWithRouter(<ConnectionsSection />)
  await userEvent.click(await screen.findByRole('button', { name: 'Actions for U of T Quercus' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }))
  const confirm = await screen.findByRole('alertdialog')
  expect(within(confirm).getByText(/also removes 3 course links/)).toBeInTheDocument()
  await userEvent.click(within(confirm).getByRole('button', { name: 'Delete' }))
  await waitFor(() => expect(removed).toHaveBeenCalled())
  expect(removed.mock.calls[0]?.[0]).toContain('detach_all=true')
})

const MATERIALS_SCHEMA = {
  namespace: 'lms.materials',
  levels: ['program', 'course'],
  plugin_id: null,
  json_schema: {
    type: 'object',
    properties: {
      sync: { type: 'boolean', default: true },
      store: { type: 'string', enum: ['online', 'local'], default: 'online' },
    },
  },
}

const materialsHandlers = (
  values: { sync: boolean; store: string } = { sync: true, store: 'online' },
) => [
  http.get(`${API}/me/settings-schemas`, () => HttpResponse.json({ items: [MATERIALS_SCHEMA] })),
  http.get(`${API}/me/settings/lms.materials`, () =>
    HttpResponse.json({
      namespace: 'lms.materials',
      scope_type: 'program',
      scope_id: 'p1',
      values,
      sources: { sync: 'default', store: 'default' },
      inherited: {},
    }),
  ),
]

test("Program settings: how the Program's courses take in their materials", async () => {
  server.use(
    ...materialsHandlers(),
    http.get(`${API}/lms/connections`, () => HttpResponse.json({ items: [connection()] })),
    http.get(`${API}/me/lms/materials/held`, () =>
      HttpResponse.json({ courses: 0, local: 0, online: 0 }),
    ),
  )
  renderWithRouter(<MaterialsSection scope={{ kind: 'program', programId: 'p1' }} />)
  expect(await screen.findByRole('switch', { name: 'Sync course materials' })).toBeChecked()
  // Named after the platform of the account's connections.
  expect(screen.getByText(/from Canvas to course files/)).toBeInTheDocument()
  expect(screen.queryByText('Synced materials')).toBeNull()
})

test('onboarding: choosing a connection shows how materials come in before going on', async () => {
  let bound = false
  const next = vi.fn<() => void>()
  server.use(
    ...materialsHandlers(),
    http.get(`${API}/lms/providers`, () => HttpResponse.json(PROVIDERS)),
    http.get(`${API}/lms/connections`, () => HttpResponse.json({ items: [connection()] })),
    http.get(`${API}/programs/p1/lms-binding`, () =>
      HttpResponse.json({
        program_id: 'p1',
        connection_id: bound ? 'k1' : null,
        connection: bound ? connection() : null,
        link_count: 0,
      }),
    ),
    http.put(`${API}/programs/p1/lms-binding`, () => {
      bound = true
      return HttpResponse.json({
        program_id: 'p1',
        connection_id: 'k1',
        connection: connection(),
        link_count: 0,
      })
    }),
  )
  renderWithRouter(
    <ConnectLmsStep programId="p1" nav={{ back: () => {}, next }} provides={new Set()} />,
  )
  await userEvent.click(await screen.findByRole('button', { name: 'Use' }))
  // The step stays: the first sync follows these as soon as the term wizard links courses.
  expect(await screen.findByRole('switch', { name: 'Sync course materials' })).toBeInTheDocument()
  expect(next).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
  expect(next).toHaveBeenCalled()
})

test('onboarding: the connection can be changed for another until a course is linked', async () => {
  let bound = 'k1'
  let links = 0
  const both = [connection(), connection({ id: 'k2', display_name: 'Other school' })]
  const binding = () => ({
    program_id: 'p1',
    connection_id: bound,
    connection: both.find((c) => c.id === bound),
    link_count: links,
  })
  server.use(
    ...materialsHandlers(),
    http.get(`${API}/lms/providers`, () => HttpResponse.json(PROVIDERS)),
    http.get(`${API}/lms/connections`, () => HttpResponse.json({ items: both })),
    http.get(`${API}/programs/p1/lms-binding`, () => HttpResponse.json(binding())),
    http.put(`${API}/programs/p1/lms-binding`, async ({ request }) => {
      bound = ((await request.json()) as { connection_id: string }).connection_id
      return HttpResponse.json(binding())
    }),
  )
  const step = (
    <ConnectLmsStep programId="p1" nav={{ back: () => {}, next: () => {} }} provides={new Set()} />
  )
  const view = renderWithRouter(step)
  await userEvent.click(await screen.findByRole('button', { name: 'Change' }))
  // "Back" leaves the choice, not the step.
  await userEvent.click(screen.getByRole('button', { name: 'Back' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Change' }))
  await userEvent.click(screen.getByRole('button', { name: 'Use' }))
  expect(await screen.findByText('Other school')).toBeInTheDocument()
  expect(await screen.findByRole('button', { name: 'Continue' })).toBeInTheDocument()
  expect(bound).toBe('k2')

  view.unmount()
  links = 1
  renderWithRouter(step)
  expect(await screen.findByText('Other school')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Change' })).not.toBeInTheDocument()
})

test("onboarding: after changing the connection, the first term takes the new one's dates", async () => {
  let bound = 'k1'
  const both = [connection(), connection({ id: 'k2', display_name: 'Other school' })]
  const binding = () => ({
    program_id: 'p1',
    connection_id: bound,
    connection: both.find((c) => c.id === bound),
    link_count: 0,
  })
  server.use(
    ...materialsHandlers(),
    http.get(`${API}/lms/providers`, () => HttpResponse.json(PROVIDERS)),
    http.get(`${API}/lms/connections`, () => HttpResponse.json({ items: both })),
    http.get(`${API}/programs/p1/lms-binding`, () => HttpResponse.json(binding())),
    http.put(`${API}/programs/p1/lms-binding`, async ({ request }) => {
      bound = ((await request.json()) as { connection_id: string }).connection_id
      return HttpResponse.json(binding())
    }),
    http.get(`${API}/programs/p1/lms/courses`, () =>
      HttpResponse.json({
        items: [
          bound === 'k1'
            ? { start_at: '2099-01-10T17:00:00Z', end_at: '2099-04-20T17:00:00Z' }
            : { start_at: '2099-09-10T17:00:00Z', end_at: '2099-12-20T17:00:00Z' },
        ],
      }),
    ),
    ...academicsHandlers({ ...defaultWorld(), terms: [], courses: [] }),
  )
  function Steps() {
    const [term, setTerm] = useState(true)
    const Step = term ? TermStep : ConnectLmsStep
    const nav = { back: () => setTerm(false), next: () => setTerm(true) }
    return <Step programId="p1" nav={nav} provides={new Set(['lms'])} />
  }
  renderWithRouter(<Steps />)
  await waitFor(() => expect(screen.getByLabelText('Name')).toHaveValue('Winter 2099'))
  await userEvent.click(screen.getByRole('button', { name: 'Back' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Change' }))
  await userEvent.click(screen.getByRole('button', { name: 'Use' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Continue' }))
  await waitFor(() => expect(screen.getByLabelText('Name')).toHaveValue('Fall 2099'))
})

test('materials left after turning the sync off can be removed', async () => {
  const removed = vi.fn<(body: unknown) => void>()
  let held = { courses: 2, local: 1, online: 4 }
  server.use(
    ...materialsHandlers({ sync: false, store: 'online' }),
    http.get(`${API}/lms/connections`, () => HttpResponse.json({ items: [connection()] })),
    http.get(`${API}/me/lms/materials/held`, () => HttpResponse.json(held)),
    http.post(`${API}/me/lms/materials:remove`, async ({ request }) => {
      removed(await request.json())
      held = { courses: 0, local: 0, online: 0 }
      return HttpResponse.json(held)
    }),
  )
  renderWithRouter(<MaterialsSection scope={{ kind: 'program', programId: 'p1' }} />)
  expect(
    await screen.findByText('5 materials in 2 courses no longer update from Canvas.'),
  ).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Remove…' }))
  const confirm = await screen.findByRole('alertdialog')
  expect(
    within(confirm).getByText('Saved in Semestra (1): deleted with their copies.'),
  ).toBeInTheDocument()
  expect(
    within(confirm).getByText('Read from Canvas (4): removed. They remain on Canvas.'),
  ).toBeInTheDocument()
  await userEvent.click(within(confirm).getByRole('button', { name: 'Remove' }))
  await waitFor(() => expect(removed).toHaveBeenCalledWith({ program_id: 'p1' }))
  await waitFor(() => expect(screen.queryByText('Synced materials')).toBeNull())
})

test("the first account added from a Program's settings becomes the Program's", async () => {
  let saved: Connection[] = []
  let bound: string | null = null
  const binding = () => ({
    program_id: 'p1',
    connection_id: bound,
    connection: saved.find((c) => c.id === bound) ?? null,
    link_count: 0,
  })
  server.use(
    http.get(`${API}/lms/providers`, () => HttpResponse.json(PROVIDERS)),
    http.get(`${API}/lms/connections`, () => HttpResponse.json({ items: saved })),
    http.post(`${API}/lms/connections`, () => {
      saved = [connection()]
      return HttpResponse.json(saved[0])
    }),
    http.get(`${API}/programs/p1/lms-binding`, () => HttpResponse.json(binding())),
    http.put(`${API}/programs/p1/lms-binding`, async ({ request }) => {
      bound = ((await request.json()) as { connection_id: string }).connection_id
      return HttpResponse.json(binding())
    }),
    http.get(`${API}/programs/p1/lms/sync/summary`, () => HttpResponse.json({ synced_at: null })),
  )
  await import('./providers/CanvasForm')
  renderWithRouter(<ProgramLmsSection scope={{ kind: 'program', programId: 'p1' }} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Add account' }))
  const dialog = await screen.findByRole('dialog')
  await userEvent.type(await within(dialog).findByLabelText('Canvas address'), 'q.utoronto.ca')
  await userEvent.type(within(dialog).getByLabelText('Access token'), '7~abcdefghxy')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Check and save' }))
  expect(
    await screen.findByRole('button', { name: 'Actions for U of T Quercus' }),
  ).toBeInTheDocument()
  expect(bound).toBe('k1')
})

test('an account being checked keeps its dialog open, so it is never used after closing', async () => {
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => (release = resolve))
  const none = { program_id: 'p1', connection_id: null, connection: null, link_count: 0 }
  server.use(
    http.get(`${API}/lms/providers`, () => HttpResponse.json(PROVIDERS)),
    http.get(`${API}/lms/connections`, () => HttpResponse.json({ items: [] })),
    http.post(`${API}/lms/connections`, async () => {
      await gate
      return HttpResponse.json(
        { error: { code: 'lms.unreachable', params: {}, request_id: 'r' } },
        { status: 502 },
      )
    }),
    http.get(`${API}/programs/p1/lms-binding`, () => HttpResponse.json(none)),
  )
  await import('./providers/CanvasForm')
  renderWithRouter(<ProgramLmsSection scope={{ kind: 'program', programId: 'p1' }} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Add account' }))
  const dialog = await screen.findByRole('dialog')
  await userEvent.type(await within(dialog).findByLabelText('Canvas address'), 'q.utoronto.ca')
  await userEvent.type(within(dialog).getByLabelText('Access token'), '7~abcdefghxy')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Check and save' }))
  const closed = () => dialog.hasAttribute('data-closed') || !dialog.isConnected
  await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
  await userEvent.keyboard('{Escape}')
  expect(closed()).toBe(false)
  // Answered, it closes as usual.
  release()
  await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeEnabled())
  await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
  await waitFor(() => expect(closed()).toBe(true))
})

test('changing the linked course waits for the button in its dialog', async () => {
  const put = vi.fn<(body: unknown) => void>()
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => (release = resolve))
  server.use(
    http.get(`${API}/courses/c1/lms-link`, () =>
      HttpResponse.json({ course_id: 'c1', link: link(), program_connection_id: 'k1' }),
    ),
    http.get(`${API}/programs/p1/lms-binding`, () =>
      HttpResponse.json({
        program_id: 'p1',
        connection_id: 'k1',
        connection: connection(),
        link_count: 1,
      }),
    ),
    http.get(`${API}/programs/p1/lms/courses`, () =>
      HttpResponse.json({
        connection_id: 'k1',
        provider: 'canvas',
        truncated: false,
        items: [
          external({ external_id: '101', name: 'This course', linked_course_id: 'c1' }),
          external({ external_id: '102', code: 'APS106H1', name: 'Next course' }),
        ],
      }),
    ),
    http.put(`${API}/courses/c1/lms-link`, async ({ request }) => {
      put(await request.json())
      await gate
      return HttpResponse.json({ course_id: 'c1', link: link(), program_connection_id: 'k1' })
    }),
  )
  renderWithRouter(<CourseLmsSection scope={{ kind: 'course', programId: 'p1', courseId: 'c1' }} />)
  await userEvent.click(await screen.findByRole('button', { name: /^Actions for/ }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Change course…' }))
  const dialog = await screen.findByRole('dialog', { name: /^Change “APS105H1/ })
  const change = within(dialog).getByRole('button', { name: 'Change' })
  expect(change).toBeDisabled()
  expect(await within(dialog).findByRole('radio', { name: /This course/ })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
  await userEvent.click(within(dialog).getByRole('radio', { name: /APS106H1/ }))
  expect(change).toBeEnabled()
  // A search that still shows the chosen course keeps it; past it, the choice is dropped: the
  // button acts only on what shows.
  await userEvent.type(within(dialog).getByRole('searchbox'), 'next')
  expect(change).toBeEnabled()
  await userEvent.type(within(dialog).getByRole('searchbox'), 'zzz')
  expect(change).toBeDisabled()
  await userEvent.clear(within(dialog).getByRole('searchbox'))
  await userEvent.click(within(dialog).getByRole('radio', { name: /APS106H1/ }))
  expect(put).not.toHaveBeenCalled()
  await userEvent.click(change)
  await waitFor(() =>
    expect(put).toHaveBeenCalledWith({ external_course_id: '102', replace: true }),
  )
  // Under way it cannot be closed (and opened for another course, which this one would close).
  await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
  await userEvent.keyboard('{Escape}')
  expect(dialog).not.toHaveAttribute('data-closed')
  release()
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test("a program's connection waits to change until no course is linked through it", async () => {
  server.use(
    http.get(`${API}/lms/connections`, () =>
      HttpResponse.json({
        items: [connection(), connection({ id: 'k2', display_name: 'Other Canvas' })],
      }),
    ),
    http.get(`${API}/programs/p1/lms-binding`, () =>
      HttpResponse.json({
        program_id: 'p1',
        connection_id: 'k1',
        connection: connection(),
        link_count: 2,
      }),
    ),
    http.get(`${API}/programs/p1/lms/sync/summary`, () => HttpResponse.json({ synced_at: null })),
  )
  renderWithRouter(<ProgramLmsSection scope={{ kind: 'program', programId: 'p1' }} />)
  expect(await screen.findByText('U of T Quercus')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Actions for U of T Quercus' }))
  const change = await screen.findByRole('menuitem', { name: /Change account…/ })
  expect(change).toHaveAttribute('aria-disabled', 'true')
  expect(change).toHaveTextContent('Unlink its courses first (2)')
  expect(screen.getByRole('menuitem', { name: /Stop using…/ })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
})

test('program course links: matches by code are linked at once, the rest each pick one', async () => {
  const linked = vi.fn<(course: string, body: unknown) => void>()
  const links: CourseLink[] = [link({ course_id: 'c3', external_course_id: '103' })]
  server.use(
    http.get(`${API}/programs/p1/lms-binding`, () =>
      HttpResponse.json({
        program_id: 'p1',
        connection_id: 'k1',
        connection: connection(),
        link_count: 1,
      }),
    ),
    http.get(`${API}/programs/p1/courses`, () =>
      HttpResponse.json({
        items: [
          academicsCourse({
            term_ids: [],
            id: 'c1',
            code: 'APS105H1',
            title: 'Computer Fundamentals',
          }),
          academicsCourse({ term_ids: [], id: 'c2', code: 'MAT188H1', title: 'Linear Algebra' }),
          academicsCourse({
            term_ids: [],
            id: 'c3',
            code: 'ECE110H1',
            title: 'Electrical Fundamentals',
          }),
        ],
      }),
    ),
    http.get(`${API}/programs/p1/lms-links`, () => HttpResponse.json({ items: links })),
    // The platform answers last: the suggestions are there when the list first shows.
    http.get(`${API}/programs/p1/lms/courses`, async () => {
      await delay(50)
      return HttpResponse.json({
        connection_id: 'k1',
        provider: 'canvas',
        truncated: false,
        items: [
          // Next term's: still suggested.
          external({
            external_id: '101',
            code: 'APS105H1 S',
            name: 'Computer Fundamentals',
            is_current: false,
            term: '2027 Winter',
            matching_course_ids: ['c1'],
            suggested_course_id: 'c1',
          }),
          external({
            external_id: '103',
            code: 'ECE110H1',
            name: 'Electrical Fundamentals',
            linked_course_id: 'c3',
            linked_course_name: 'ECE110H1',
          }),
        ],
      })
    }),
    http.put(`${API}/courses/:id/lms-link`, async ({ params, request }) => {
      linked(String(params.id), await request.json())
      return HttpResponse.json({ course_id: params.id, link: null, program_connection_id: 'k1' })
    }),
  )
  renderWithRouter(<ProgramCoursesSection scope={{ kind: 'program', programId: 'p1' }} />)
  const unlinked = await screen.findByRole('region', { name: 'Not linked · 2' })
  expect(
    within(unlinked).getByText('Courses with a matching code on Canvas: 1'),
  ).toBeInTheDocument()
  expect(
    within(unlinked).getByText(/APS105H1 S · Computer Fundamentals · 2027 Winter/),
  ).toBeInTheDocument()
  // The linked course is in the table, not offered again.
  const table = screen.getByRole('region', { name: 'Linked · 1' })
  expect(within(table).getByText('Electrical Fundamentals')).toBeInTheDocument()
  await userEvent.click(within(unlinked).getByRole('button', { name: 'Link' }))
  await waitFor(() =>
    expect(linked).toHaveBeenCalledWith('c1', { external_course_id: '101', replace: false }),
  )
  expect(linked).toHaveBeenCalledOnce()
})

test('program course links: a failed read says so and can be retried', async () => {
  let fail = true
  server.use(
    http.get(`${API}/programs/p1/lms-binding`, () =>
      HttpResponse.json({
        program_id: 'p1',
        connection_id: 'k1',
        connection: connection(),
        link_count: 0,
      }),
    ),
    http.get(`${API}/programs/p1/courses`, () =>
      fail
        ? HttpResponse.json(
            { error: { code: 'common.internal', params: {}, request_id: 'r' } },
            { status: 500 },
          )
        : HttpResponse.json({
            items: [academicsCourse({ term_ids: [], id: 'c1', code: 'APS105H1' })],
          }),
    ),
    http.get(`${API}/programs/p1/lms-links`, () => HttpResponse.json({ items: [] })),
    http.get(`${API}/programs/p1/lms/courses`, () =>
      HttpResponse.json({ connection_id: 'k1', provider: 'canvas', truncated: false, items: [] }),
    ),
  )
  renderWithRouter(<ProgramCoursesSection scope={{ kind: 'program', programId: 'p1' }} />)
  const retry = await screen.findByRole('button', { name: 'Retry' })
  fail = false
  await userEvent.click(retry)
  expect(await screen.findByRole('region', { name: 'Not linked · 1' })).toBeInTheDocument()
})

test('program course links: a failed read of the connection says so and can be retried', async () => {
  let fail = true
  server.use(
    http.get(`${API}/programs/p1/lms-binding`, () => {
      if (fail) {
        const { status, body } = apiError('common.internal', 500)
        return HttpResponse.json(body, { status })
      }
      return HttpResponse.json({
        program_id: 'p1',
        connection_id: null,
        connection: null,
        link_count: 0,
      })
    }),
    http.get(`${API}/programs/p1/courses`, () => HttpResponse.json({ items: [] })),
  )
  renderWithRouter(<ProgramCoursesSection scope={{ kind: 'program', programId: 'p1' }} />)
  const retry = await screen.findByRole('button', { name: 'Retry' })
  fail = false
  await userEvent.click(retry)
  expect(await screen.findByText('No account chosen')).toBeVisible()
})

test('in the desktop app, signing in without a readable address says so at the address', async () => {
  server.use(
    http.get(`${API}/lms/providers`, () =>
      HttpResponse.json({ items: [{ ...PROVIDERS.items[0], sign_in: true }] }),
    ),
    http.get(`${API}/lms/connections`, () => HttpResponse.json({ items: [] })),
    ...materialsHandlers(),
  )
  const signIn = vi.fn<NonNullable<DesktopBridge['signIn']>>(async () => null)
  Object.assign(installApp().bridge, { signIn })
  onTestFinished(removeApp)
  await import('./providers/CanvasForm')
  renderWithRouter(<ConnectionsSection />)
  await userEvent.click(await screen.findByRole('button', { name: 'Add account' }))
  const dialog = await screen.findByRole('dialog')
  const expectAddressError = () => {
    const address = within(dialog).getByLabelText('Canvas address')
    expect(address).toBeInvalid()
    expect(address).toHaveAccessibleDescription('Check the address')
    expect(address).toHaveFocus()
    return address
  }

  // A token made by signing in, with nothing typed.
  await userEvent.click(await within(dialog).findByRole('button', { name: /Access token/ }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Sign in to Canvas' }))
  await userEvent.type(expectAddressError(), 'my school')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Sign in to Canvas' }))
  expectAddressError()

  // The school sign-in asks for the same address.
  await userEvent.click(within(dialog).getByRole('button', { name: 'Back' }))
  await userEvent.click(within(dialog).getByRole('button', { name: /School account/ }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'I understand, continue' }))
  await userEvent.clear(within(dialog).getByLabelText('Canvas address'))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Sign in to Canvas' }))
  expectAddressError()
  expect(signIn).not.toHaveBeenCalled()
})

test('course settings: guidance without a binding, then the sync switch and unlink', async () => {
  const scope = { kind: 'course', programId: 'p1', courseId: 'c1' } as const
  server.use(
    http.get(`${API}/lms/providers`, () => HttpResponse.json(PROVIDERS)),
    http.get(`${API}/courses/c1/lms-link`, () =>
      HttpResponse.json({ course_id: 'c1', link: null, program_connection_id: null }),
    ),
    http.get(`${API}/lms/connections`, () => HttpResponse.json({ items: [connection()] })),
    http.get(`${API}/programs/p1/lms-binding`, () =>
      HttpResponse.json({ program_id: 'p1', connection_id: null, connection: null, link_count: 0 }),
    ),
  )
  const bound = vi.fn<(body: unknown) => void>()
  server.use(
    http.put(`${API}/programs/p1/lms-binding`, async ({ request }) => {
      bound(await request.json())
      return HttpResponse.json({
        program_id: 'p1',
        connection_id: 'k1',
        connection: connection(),
        link_count: 0,
      })
    }),
  )
  const first = renderWithRouter(<CourseLmsSection scope={scope} />)
  // The Program's account can be chosen right here.
  await userEvent.click(await screen.findByRole('button', { name: 'Use U of T Quercus' }))
  await waitFor(() => expect(bound).toHaveBeenCalledWith({ connection_id: 'k1' }))
  first.unmount()

  const patched = vi.fn<(body: unknown) => void>()
  const settingsPatched = vi.fn<(body: unknown) => void>()
  const deleted = vi.fn<() => void>()
  const state = {
    course_id: 'c1',
    link: link(),
    program_connection_id: 'k1',
    materials: { local: 2, online: 5 },
  }
  server.use(
    http.get(`${API}/courses/c1/lms-link`, () => HttpResponse.json(state)),
    http.get(`${API}/me/lms/materials/held`, () =>
      HttpResponse.json({ courses: 0, local: 0, online: 0 }),
    ),
    http.get(`${API}/me/settings-schemas`, () => HttpResponse.json({ items: [MATERIALS_SCHEMA] })),
    // Local copies for the Program's courses; this one follows that.
    http.get(`${API}/me/settings/lms.materials`, () =>
      HttpResponse.json({
        namespace: 'lms.materials',
        scope_type: 'course',
        scope_id: 'c1',
        values: { sync: true, store: 'local' },
        sources: { sync: 'default', store: 'program' },
        inherited: {
          sync: { value: true, source: 'default' },
          store: { value: 'local', source: 'program' },
        },
      }),
    ),
    http.patch(`${API}/me/settings/lms.materials`, async ({ request }) => {
      settingsPatched(await request.json())
      return HttpResponse.json({
        namespace: 'lms.materials',
        scope_type: 'course',
        scope_id: 'c1',
        values: { sync: false, store: 'local' },
        sources: { sync: 'course', store: 'program' },
        inherited: {
          sync: { value: true, source: 'default' },
          store: { value: 'local', source: 'program' },
        },
      })
    }),
    http.get(`${API}/programs/p1/lms-binding`, () =>
      HttpResponse.json({
        program_id: 'p1',
        connection_id: 'k1',
        connection: connection(),
        link_count: 1,
      }),
    ),
    http.patch(`${API}/courses/c1/lms-link`, async ({ request }) => {
      patched(await request.json())
      // The course's link state as it now is, like every change of the link answers.
      return HttpResponse.json(state)
    }),
    http.delete(`${API}/courses/c1/lms-link`, () => {
      deleted()
      return HttpResponse.json({ course_id: 'c1', link: null, program_connection_id: 'k1' })
    }),
    // Once unlinked, the section offers the platform's courses to link again.
    http.get(`${API}/courses/c1`, () =>
      HttpResponse.json(academicsCourse({ id: 'c1', term_ids: [] })),
    ),
    http.get(`${API}/programs/p1/lms/courses`, () =>
      HttpResponse.json({ connection_id: 'k1', provider: 'canvas', truncated: false, items: [] }),
    ),
  )
  renderWithRouter(<CourseLmsSection scope={scope} />)
  expect(await screen.findByText('APS105H1 · Computer Fundamentals')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Open in Canvas' })).toHaveAttribute(
    'href',
    'https://q.utoronto.ca/courses/101',
  )
  await userEvent.click(screen.getByRole('switch', { name: 'Sync this course' }))
  await waitFor(() => expect(patched).toHaveBeenCalledWith({ sync_enabled: false }))
  await userEvent.click(screen.getByRole('button', { name: /^Actions for/ }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Unlink…' }))
  const confirm = await screen.findByRole('alertdialog')
  // What happens to the materials, in numbers.
  expect(
    within(confirm).getByText("Saved in Semestra (2): they stay in the course's files."),
  ).toBeInTheDocument()
  expect(
    within(confirm).getByText(
      "Read from Canvas (5): removed from the course's files. They remain on Canvas.",
    ),
  ).toBeInTheDocument()
  await userEvent.click(within(confirm).getByRole('button', { name: 'Unlink' }))
  await waitFor(() => expect(deleted).toHaveBeenCalled())
  // The unlink's answer shows at once, without reading the link again.
  await waitFor(() =>
    expect(screen.queryByText('APS105H1 · Computer Fundamentals')).not.toBeInTheDocument(),
  )
})

test("course settings: the course's materials use the Program's settings until it has its own", async () => {
  const scope = { kind: 'course', programId: 'p1', courseId: 'c1' } as const
  const patched = vi.fn<(body: unknown) => void>()
  const answer = (sources: Record<string, string>) => ({
    namespace: 'lms.materials',
    scope_type: 'course',
    scope_id: 'c1',
    values: { sync: true, store: 'local' },
    sources,
    inherited: {
      sync: { value: true, source: 'default' },
      store: { value: 'local', source: 'program' },
    },
  })
  server.use(
    http.get(`${API}/courses/c1/lms-link`, () =>
      HttpResponse.json({
        course_id: 'c1',
        link: link(),
        program_connection_id: 'k1',
        materials: { local: 0, online: 0 },
      }),
    ),
    http.get(`${API}/programs/p1/lms-binding`, () =>
      HttpResponse.json({
        program_id: 'p1',
        connection_id: 'k1',
        connection: connection(),
        link_count: 1,
      }),
    ),
    http.get(`${API}/me/lms/materials/held`, () =>
      HttpResponse.json({ courses: 0, local: 0, online: 0 }),
    ),
    http.get(`${API}/me/settings-schemas`, () => HttpResponse.json({ items: [MATERIALS_SCHEMA] })),
    http.get(`${API}/me/settings/lms.materials`, () =>
      HttpResponse.json(answer({ sync: 'default', store: 'program' })),
    ),
    http.patch(`${API}/me/settings/lms.materials`, async ({ request }) => {
      patched(await request.json())
      return HttpResponse.json(answer({ sync: 'course', store: 'course' }))
    }),
  )
  renderWithRouter(<CourseMaterialsSection scope={scope} />)
  const sync = await screen.findByRole('switch', { name: 'Sync course materials' })
  expect(sync).toBeChecked()
  expect(sync).toHaveAttribute('aria-disabled', 'true')

  await userEvent.click(screen.getByRole('switch', { name: 'Use program settings' }))
  await waitFor(() =>
    expect(patched).toHaveBeenCalledWith({
      scope_type: 'course',
      scope_id: 'c1',
      values: { sync: true, store: 'local' },
    }),
  )
  await waitFor(() => expect(sync).not.toHaveAttribute('aria-disabled', 'true'))
})

test.each([
  ['ok', 'Working'],
  ['stale', 'Partly out of date'],
  ['failed', 'Sync error'],
] as const)('course settings tell how the last sync went: %s', async (syncState, badge) => {
  const scope = { kind: 'course', programId: 'p1', courseId: 'c1' } as const
  server.use(
    http.get(`${API}/courses/c1/lms-link`, () =>
      HttpResponse.json({
        course_id: 'c1',
        link: link({ sync_state: syncState, sync_enabled: false }),
        program_connection_id: 'k1',
        materials: { local: 0, online: 0 },
      }),
    ),
    http.get(`${API}/lms/connections`, () => HttpResponse.json({ items: [connection()] })),
    http.get(`${API}/programs/p1/lms-binding`, () =>
      HttpResponse.json({ program_id: 'p1', connection_id: 'k1', connection: null, link_count: 1 }),
    ),
  )
  renderWithRouter(<CourseLmsSection scope={scope} />)
  expect(await screen.findByText(badge)).toBeInTheDocument()
})

test('course settings tell when the connection needs reconnecting, before how the sync went', async () => {
  const scope = { kind: 'course', programId: 'p1', courseId: 'c1' } as const
  const broken = connection({ status: 'error', last_error_code: 'lms.invalid_credentials' })
  server.use(
    http.get(`${API}/courses/c1/lms-link`, () =>
      HttpResponse.json({
        course_id: 'c1',
        link: link({ sync_state: 'ok', synced_at: '2026-09-01T10:00:00Z', sync_enabled: false }),
        program_connection_id: 'k1',
        materials: { local: 0, online: 0 },
      }),
    ),
    http.get(`${API}/lms/connections`, () => HttpResponse.json({ items: [broken] })),
    http.get(`${API}/programs/p1/lms-binding`, () =>
      HttpResponse.json({
        program_id: 'p1',
        connection_id: 'k1',
        connection: broken,
        link_count: 1,
      }),
    ),
  )
  renderWithRouter(<CourseLmsSection scope={scope} />)
  expect(await screen.findByText('Credentials invalid')).toBeInTheDocument()
  expect(screen.queryByText('Working')).toBeNull()
  const alert = screen.getByRole('alert')
  expect(within(alert).getByText('Canvas needs to be reconnected.')).toBeInTheDocument()
  expect(within(alert).getByRole('button', { name: 'Reconnect' })).toBeInTheDocument()
})

test("the gradebook's syllabus import reads the linked course's syllabus into a review", async () => {
  const started = vi.fn<() => void>()
  server.use(
    http.get(`${API}/ai/status`, () =>
      HttpResponse.json({
        items: [
          {
            purpose: 'extraction',
            available: true,
            source: 'default',
            provider_id: 'pv1',
            provider_kind: 'anthropic',
            provider_name: 'Anthropic',
            model: 'claude-haiku-5-5',
          },
        ],
      }),
    ),
    http.get(`${API}/courses/c1/lms-link`, () =>
      HttpResponse.json({ course_id: 'c1', link: link(), program_connection_id: 'k1' }),
    ),
    http.post(`${API}/courses/c1/lms/imports\\:syllabus`, () => {
      started()
      return HttpResponse.json({ session_id: 's1', program_id: 'p1', count: 0 })
    }),
    http.get(`${API}/imports/s1`, () => HttpResponse.json({ id: 's1', items: [] })),
    http.get(`${API}/courses/c1/lms/syllabus`, () => HttpResponse.json({ html: syllabusHtml })),
  )
  // Nothing on the platform: nothing to read, so no start (as in the Canvas tab).
  let syllabusHtml: string | null = null
  const onStarted = vi.fn<(session: ImportSessionDetail) => void>()
  const empty = renderWithRouter(<SyllabusPicker courseId="c1" onStarted={onStarted} />)
  expect(await screen.findByText('No syllabus on Canvas')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Read syllabus' })).toBeNull()
  empty.unmount()
  syllabusHtml = '<p>Grading: labs 20%</p>'
  renderWithRouter(<SyllabusPicker courseId="c1" onStarted={onStarted} />)
  expect(await screen.findByText('Canvas syllabus')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Read syllabus' }))
  await waitFor(() => expect(onStarted).toHaveBeenCalledWith(expect.objectContaining({ id: 's1' })))
  expect(started).toHaveBeenCalledOnce()
})

test("the gradebook's assignment picker offers what the server says each can still become", async () => {
  const sent: Record<string, unknown> = {}
  const assignment = (external_id: string, name: string, points: number, rest: object) => ({
    external_id,
    name,
    points,
    group_name: 'Labs',
    state: 'unsubmitted',
    due_state: 'none',
    ...rest,
  })
  server.use(
    http.get(`${API}/courses/c1/lms-link`, () =>
      HttpResponse.json({ course_id: 'c1', link: link(), program_connection_id: 'k1' }),
    ),
    http.get(`${API}/courses/c1/lms/assignments`, () =>
      HttpResponse.json({
        items: [
          assignment('a1', 'Lab 1', 10, { imported_as: null, import_action: 'import' }),
          assignment('a2', 'Lab 2', 10, {
            imported_as: { kind: 'assessment', id: 'as2' },
            import_action: null,
          }),
          // Worth no points, a to-do already: it can still go into the gradebook.
          assignment('a3', 'Reading', 0, {
            imported_as: { kind: 'task', id: 't3' },
            import_action: 'add_to_gradebook',
          }),
        ],
        new_ids: [],
        truncated: false,
      }),
    ),
    http.post(`${API}/courses/c1/lms/imports\\::kind`, async ({ request, params }) => {
      sent[String(params.kind)] = await request.json()
      return HttpResponse.json({ session_id: 's1', program_id: 'p1', count: 1 })
    }),
    http.get(`${API}/imports/s1`, () => HttpResponse.json({ id: 's1', items: [] })),
  )
  const onStarted = vi.fn<(session: ImportSessionDetail) => void>()
  renderWithRouter(<AssignmentPicker courseId="c1" onStarted={onStarted} />)
  expect(await screen.findByRole('checkbox', { name: /Lab 2/ })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
  expect(screen.getByRole('checkbox', { name: /Reading/ })).not.toHaveAttribute('aria-disabled')
  await whenIdle()
  // Ticking one renders its box and the button that counts them, not the list or the other options.
  const renders = await countRenders(() =>
    userEvent.click(screen.getByRole('checkbox', { name: /Lab 1/ })),
  )
  expect(renders.get('AssignmentPicker')).toBe(0)
  expect(renders.get('AssignmentOption')).toBe(0)
  expect(renders.get('SelectCheckbox')).toBe(1)
  expect(renders.get('StartButton')).toBe(1)
  await userEvent.click(screen.getByRole('checkbox', { name: /Reading/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Import 2' }))
  await waitFor(() => expect(onStarted).toHaveBeenCalled())
  expect(sent).toEqual({
    assignments: { external_ids: ['a1'] },
    gradebook: { external_ids: ['a3'] },
  })
})

test('the course picker suggests the course with the same code', () => {
  const groups = pickerGroups(
    [
      external({
        external_id: '1',
        code: 'APS105H1 F LEC0101',
        name: 'Computer Fundamentals',
        term: '2026 Fall',
        matching_course_ids: ['c1'],
      }),
      external({ external_id: '2', code: 'MAT188H1 F', name: 'Linear Algebra', term: '2026 Fall' }),
    ],
    'c1',
  )
  expect(groups.map((g) => [g.label, g.items.map((c) => c.external_id)])).toEqual([
    ['Suggested', ['1']],
    ['2026 Fall', ['2']],
  ])
})

test('the picker suggests a match from any term and lists courses linked elsewhere last', () => {
  const next = external({
    external_id: '3',
    code: 'APS105H1',
    name: 'Computer Fundamentals',
    term: '2027 Winter',
    is_current: false,
    matching_course_ids: ['c1'],
  })
  const taken = external({
    external_id: '4',
    code: 'ECE110H1',
    name: 'Electrical',
    linked_course_id: 'c9',
    linked_course_name: 'ECE110H1',
  })
  const shown = [external({ external_id: '2', code: 'MAT188H1', name: 'Linear Algebra' }), taken]
  const groups = pickerGroups([...shown, next], 'c1')
  expect(groups.map((g) => [g.label, g.items.map((c) => c.external_id)])).toEqual([
    ['Suggested', ['3']],
    ['2026 Fall', ['2']],
    ['Linked to other courses', ['4']],
  ])
})

test('external courses group by term, current terms first', () => {
  const groups = groupByTerm([
    external({ external_id: '1', name: 'Old', term: '2025 Fall', is_current: false }),
    external({ external_id: '2', name: 'Now', term: '2026 Fall' }),
    external({ external_id: '3', name: 'Sandbox', term: null, is_current: false }),
  ])
  expect(groups.map((g) => g.term)).toEqual(['2026 Fall', '2025 Fall', 'No term'])
})

test('the course picker ticks the term’s courses, skips linked ones and adds them straight away', async () => {
  const started = vi.fn<(body: unknown) => void>()
  server.use(
    http.get(`${API}/programs/p1/lms-binding`, () =>
      HttpResponse.json({ program_id: 'p1', connection_id: 'k1', connection: null, link_count: 1 }),
    ),
    http.get(`${API}/programs/p1/lms/courses`, () =>
      HttpResponse.json({
        connection_id: 'k1',
        provider: 'canvas',
        truncated: false,
        items: [
          external({
            external_id: '101',
            code: 'APS105H1',
            name: 'Computer Fundamentals',
            start_at: '2026-09-08T04:00:00Z',
            end_at: '2026-12-20T05:00:00Z',
          }),
          external({
            external_id: '103',
            code: 'ECE110H1',
            name: 'Electrical Fundamentals',
            term: '2026 Winter',
            is_current: false,
            start_at: '2026-01-06T05:00:00Z',
            end_at: '2026-04-30T04:00:00Z',
          }),
          external({
            external_id: '102',
            code: 'MAT188H1',
            name: 'Linear Algebra',
            linked_course_id: 'c9',
            linked_course_name: 'MAT188',
          }),
        ],
      }),
    ),
    http.post(`${API}/programs/p1/lms/imports:courses`, async ({ request }) => {
      started(await request.json())
      return HttpResponse.json({ session_id: 's1', program_id: 'p1', count: 1 })
    }),
    http.get(`${API}/imports/s1`, () => HttpResponse.json({ id: 's1', items: [] })),
  )
  const onStarted = vi.fn<(session: ImportSessionDetail) => void>()
  renderWithRouter(
    <CoursePicker
      programId="p1"
      target={{ startDate: '2026-09-08', endDate: '2026-12-08' }}
      onStarted={onStarted}
    />,
  )
  expect(await screen.findByRole('checkbox', { name: /Linear Algebra/ })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
  expect(screen.getByText('Linked to MAT188')).toBeInTheDocument()
  // Running during the new term: ticked to begin with; another term's course is not.
  expect(screen.getByRole('checkbox', { name: /Computer Fundamentals/ })).toBeChecked()
  expect(screen.getByRole('checkbox', { name: /Electrical Fundamentals/ })).not.toBeChecked()
  await userEvent.click(screen.getByRole('button', { name: 'Add 1 courses' }))
  await waitFor(() => expect(onStarted).toHaveBeenCalled())
  expect(started).toHaveBeenCalledWith({
    external_course_ids: ['101'],
    term_wizard: true,
    start_date: '2026-09-08',
    end_date: '2026-12-08',
  })
})

test('editing the address asks for the token again', async () => {
  server.use(
    http.get(`${API}/lms/providers`, () => HttpResponse.json(PROVIDERS)),
    http.get(`${API}/lms/connections`, () => HttpResponse.json({ items: [connection()] })),
  )
  renderWithRouter(<ConnectionsSection />)
  await userEvent.click(await screen.findByRole('button', { name: /^Actions for / }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }))
  const dialog = await screen.findByRole('dialog')
  const save = within(dialog).getByRole('button', { name: 'Check and save' })
  expect(save).toBeEnabled()
  const address = within(dialog).getByLabelText('Canvas address')
  await userEvent.clear(address)
  await userEvent.type(address, 'https://elsewhere.example.com')
  expect(save).toBeDisabled()
  await userEvent.type(within(dialog).getByLabelText('New access token'), '7~abcdefghxy')
  expect(save).toBeEnabled()
})

test('the term announcements card reads the whole term at once, newest first', async () => {
  const reads = vi.fn<() => void>()
  server.use(
    http.get(`${API}/programs/p1/courses`, () =>
      HttpResponse.json({
        items: [
          { id: 'c1', program_id: 'p1', title: 'Calculus', code: 'MAT137' },
          { id: 'c2', program_id: 'p1', title: 'Physics', code: 'PHY131' },
        ],
        next_cursor: null,
      }),
    ),
    http.get(`${API}/terms/t1/lms/announcements`, () => {
      reads()
      return HttpResponse.json({
        items: [
          {
            course_id: 'c2',
            external_id: 'n2',
            title: 'Lab moved',
            posted_at: '2026-10-02T10:00:00Z',
          },
          {
            course_id: 'c1',
            external_id: 'n1',
            title: 'Quiz 1',
            posted_at: '2026-10-01T10:00:00Z',
          },
        ],
        linked_course_ids: ['c1', 'c2'],
        truncated: false,
      })
    }),
  )
  renderWithRouter(
    <AnnouncementsCard
      scope={{ kind: 'term', programId: 'p1', termId: 't1' }}
      size="m"
      instanceId="i1"
      settings={{}}
    />,
  )
  const items = await screen.findAllByRole('listitem')
  expect(items.map((li) => li.textContent)).toEqual([
    expect.stringContaining('Lab moved'),
    expect.stringContaining('Quiz 1'),
  ])
  expect(reads).toHaveBeenCalledOnce()
})

test('the term announcements card says when the platform could not be read', async () => {
  server.use(
    http.get(`${API}/programs/p1/courses`, () =>
      HttpResponse.json({ items: [], next_cursor: null }),
    ),
    http.get(`${API}/terms/t1/lms/announcements`, () => {
      const { status, body } = apiError('lms.forbidden', 403)
      return HttpResponse.json(body, { status })
    }),
  )
  renderWithRouter(
    <AnnouncementsCard
      scope={{ kind: 'term', programId: 'p1', termId: 't1' }}
      size="m"
      instanceId="i1"
      settings={{}}
    />,
  )
  expect(await screen.findByText("Couldn't load this")).toBeInTheDocument()
})

test("course links list the course's web tools on other sites, not its own pages or hidden tools", async () => {
  const tab = (id: string, kind: string, label: string, hidden = false) => ({
    external_id: id,
    web_url: `https://q.utoronto.ca/courses/101/${id}`,
    kind,
    label,
    position: 0,
    hidden,
  })
  server.use(
    http.post(`${API}/me/ui-state\\:get`, () => HttpResponse.json({ items: {} })),
    http.get(`${API}/courses/c1/lms-link`, () => HttpResponse.json({ link: link() })),
    http.get(`${API}/courses/c1/lms`, () =>
      HttpResponse.json({
        link: link(),
        navigation: [
          tab('modules', 'modules', 'Modules'),
          tab('tool_1', 'external', 'Piazza'),
          tab('tool_2', 'external', 'Old quizzes', true),
          tab('tool_3', 'external', 'Gradescope'),
          { ...tab('tool_4', 'external', 'Script'), web_url: 'javascript:alert(1)' },
        ],
      } as unknown as CourseOverview),
    ),
  )
  renderWithRouter(
    <dl>
      <CourseLinks
        programId="p1"
        courseId="c1"
        Row={({ label, children }) => (
          <div>
            <dt>{label}</dt>
            <dd>{children}</dd>
          </div>
        )}
      />
    </dl>,
  )
  const piazza = await screen.findByRole('link', { name: 'Piazza' })
  expect(piazza).toHaveAttribute('href', 'https://q.utoronto.ca/courses/101/tool_1')
  expect(piazza).toHaveAttribute('target', '_blank')
  expect(screen.getAllByRole('link').map((a) => a.textContent)).toEqual(['Piazza', 'Gradescope'])
  // Opened after the same question as any other link to a site.
  await userEvent.click(piazza)
  expect(
    await screen.findByRole('alertdialog', { name: 'Open an external site?' }),
  ).toHaveTextContent('https://q.utoronto.ca/courses/101/tool_1')
})

test('an unlinked course has no course links row and asks nothing of the platform', async () => {
  const linkRead = vi.fn<() => void>()
  const overview = vi.fn<() => void>()
  server.use(
    http.get(`${API}/courses/c1/lms-link`, () => {
      linkRead()
      return HttpResponse.json({ link: null })
    }),
    http.get(`${API}/courses/c1/lms`, () => {
      overview()
      return HttpResponse.json({})
    }),
  )
  renderWithRouter(<CourseLinks programId="p1" courseId="c1" Row={() => <div>row</div>} />)
  await waitFor(() => expect(linkRead).toHaveBeenCalled())
  expect(screen.queryByText('row')).not.toBeInTheDocument()
  expect(overview).not.toHaveBeenCalled()
})

test('the course info card shows its facts and the LMS rows together', async () => {
  server.use(
    http.post(`${API}/me/ui-state\\:get`, () => HttpResponse.json({ items: {} })),
    http.get(`${API}/courses/c1`, () =>
      HttpResponse.json(academicsCourse({ id: 'c1', term_ids: [], title: 'Programming' })),
    ),
    http.get(`${API}/programs/p1/terms`, () => HttpResponse.json({ items: [], next_cursor: null })),
    http.get(`${API}/courses/c1/lms-link`, () => HttpResponse.json({ link: link() })),
    http.get(`${API}/courses/c1/lms`, async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
      return HttpResponse.json({
        link: link(),
        navigation: [
          {
            external_id: 'tool_1',
            web_url: 'https://piazza.com/x',
            kind: 'external',
            label: 'Piazza',
            position: 0,
            hidden: false,
          },
        ],
      } as unknown as CourseOverview)
    }),
  )
  renderWithRouter(
    <CourseInfoCard
      scope={{ kind: 'course', programId: 'p1', courseId: 'c1' }}
      size="l"
      instanceId="i1"
      settings={{}}
    />,
  )
  expect(await screen.findByText('Programming')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Piazza' })).toBeInTheDocument()
})
