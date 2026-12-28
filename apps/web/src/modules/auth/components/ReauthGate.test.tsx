import { accountEmailChangeStartMutation } from '@semestra/api-client/react-query'
import { useMutation } from '@tanstack/react-query'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { expect, test, vi } from 'vitest'
import { save } from '@/modules/desktop/save'
import { API, apiError, renderWithRouter, server, user } from '@/test-utils'
import { AuthContext } from '../useAuth'
import { ReauthGate } from './ReauthGate'

function Action() {
  const action = useMutation(accountEmailChangeStartMutation())
  const send = () => action.mutate({ body: { new_email: 'new@example.com' } })
  return (
    <ReauthGate error={action.error} onVerified={send}>
      <button type="button" onClick={send}>
        Act
      </button>
    </ReauthGate>
  )
}

test('confirming again starts afresh, without the last password', async () => {
  let needed = true
  server.use(
    http.get(`${API}/auth/config`, () => HttpResponse.json({ google_client_id: null })),
    http.get(`${API}/account/reauth`, () => HttpResponse.json({ remaining_seconds: 600 })),
    http.post(`${API}/account/reauth/password`, () => {
      needed = false
      return HttpResponse.json({ remaining_seconds: 600 })
    }),
    http.post(`${API}/account/email/change-start`, () =>
      needed
        ? HttpResponse.json(apiError('auth.reauth_required', 403).body, { status: 403 })
        : HttpResponse.json({ resend_in_seconds: 60, expires_in_seconds: 600 }),
    ),
  )
  renderWithRouter(
    <AuthContext.Provider value={{ user, isLoading: false, signOut: async () => {} }}>
      <Action />
    </AuthContext.Provider>,
  )

  await userEvent.click(await screen.findByRole('button', { name: 'Act' }))
  await userEvent.type(await screen.findByLabelText('Password'), 'correct horse')
  await userEvent.click(screen.getByRole('button', { name: 'Confirm' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Act' })).toBeVisible())

  needed = true // e.g. the page stayed open past the 10 minutes
  await userEvent.click(screen.getByRole('button', { name: 'Act' }))
  await waitFor(() => expect(screen.getByLabelText('Password')).toHaveValue(''))
})

/** A closed dialog either unmounts the gate at once, or keeps it while it animates out. */
function Closable({ sent, leaving }: { sent: () => void; leaving: boolean }) {
  const [open, setOpen] = useState(true)
  const action = useMutation(accountEmailChangeStartMutation())
  const send = () => {
    sent()
    action.mutate({ body: { new_email: 'new@example.com' } })
  }
  return (
    <>
      <button type="button" onClick={() => setOpen(false)}>
        Close
      </button>
      {open || leaving ? (
        <div data-closed={open ? undefined : ''}>
          <ReauthGate error={action.error} onVerified={send}>
            <button type="button" onClick={send}>
              Act
            </button>
          </ReauthGate>
        </div>
      ) : null}
    </>
  )
}

test.each([
  ['gone', false],
  ['closing', true],
])('a check answered after its dialog is %s does not send the action', async (_, leaving) => {
  const sent = vi.fn<() => void>()
  let answer = () => {}
  const answered = new Promise<void>((resolve) => (answer = resolve))
  const checked = vi.fn<() => void>()
  server.use(
    http.get(`${API}/auth/config`, () => HttpResponse.json({ google_client_id: null })),
    http.get(`${API}/account/reauth`, () => HttpResponse.json({ remaining_seconds: 600 })),
    http.post(`${API}/account/reauth/password`, async () => {
      await answered
      checked()
      return HttpResponse.json({ remaining_seconds: 600 })
    }),
    http.post(`${API}/account/email/change-start`, () =>
      HttpResponse.json(apiError('auth.reauth_required', 403).body, { status: 403 }),
    ),
  )
  const { queryClient } = renderWithRouter(
    <AuthContext.Provider value={{ user, isLoading: false, signOut: async () => {} }}>
      <Closable sent={sent} leaving={leaving} />
    </AuthContext.Provider>,
  )

  await userEvent.click(await screen.findByRole('button', { name: 'Act' }))
  await userEvent.type(await screen.findByLabelText('Password'), 'correct horse{Enter}')
  await userEvent.click(screen.getByRole('button', { name: 'Close' }))
  answer()

  await waitFor(() => expect(checked).toHaveBeenCalled())
  await waitFor(() => expect(queryClient.isMutating()).toBe(0))
  expect(sent).toHaveBeenCalledTimes(1)
})

test('a check answered while its window is closing does not send the action', async () => {
  let answer = () => {}
  const answered = new Promise<void>((resolve) => (answer = resolve))
  let sends = 0
  server.use(
    http.get(`${API}/auth/config`, () => HttpResponse.json({ google_client_id: null })),
    http.get(`${API}/account/reauth`, () => HttpResponse.json({ remaining_seconds: 600 })),
    http.post(`${API}/account/reauth/password`, async () => {
      await answered
      return HttpResponse.json({ remaining_seconds: 600 })
    }),
    http.post(`${API}/account/email/change-start`, () => {
      sends += 1
      return HttpResponse.json(apiError('auth.reauth_required', 403).body, { status: 403 })
    }),
  )
  const { queryClient } = renderWithRouter(
    <AuthContext.Provider value={{ user, isLoading: false, signOut: async () => {} }}>
      <Action />
    </AuthContext.Provider>,
  )

  await userEvent.click(await screen.findByRole('button', { name: 'Act' }))
  await userEvent.type(await screen.findByLabelText('Password'), 'correct horse{Enter}')
  // The desktop app hides a window it closes and keeps its page until everything is answered.
  const saved = save(queryClient)
  answer()
  await saved
  expect(sends).toBe(1)

  // Opened again before it was gone: confirming anew sends the action.
  await userEvent.type(screen.getByLabelText('Password'), '{Enter}')
  await waitFor(() => expect(sends).toBe(2))
})
