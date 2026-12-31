import { cleanup, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, expect, test } from 'vitest'
import { API, renderWithQuery, server } from '@/test-utils'
import type { SettingsSectionContribution } from '../extensions'
import { NamespaceForm } from './NamespaceForm'
import { SectionFrame } from './SettingsSections'

afterEach(() => {
  cleanup()
})

const NAMESPACE = 'plugin.template'

const schemas = {
  items: [
    {
      namespace: NAMESPACE,
      levels: ['account', 'program'],
      plugin_id: 'template',
      json_schema: {
        type: 'object',
        properties: {
          compact: { type: 'boolean', default: false, title: 'Compact' },
          greeting: { type: 'string', enum: ['formal', 'casual'], default: 'casual' },
          countdown_steps: { type: 'integer', minimum: 1, maximum: 20, default: 3 },
        },
      },
    },
  ],
}

type Resolved = {
  values: Record<string, unknown>
  sources: Record<string, string>
  inherited?: Record<string, { value: unknown; source: string }>
}

/** An in-memory backend for one namespace; `patches` and `resets` record what was sent. */
function backend(initial: Resolved) {
  const state = {
    ...initial,
    patches: [] as Record<string, unknown>[],
    resets: [] as string[],
    scopes: [] as string[],
  }
  const resolved = (scopeType: string) => ({
    namespace: NAMESPACE,
    scope_type: scopeType,
    scope_id: scopeType === 'account' ? null : 'p1',
    values: state.values,
    sources: state.sources,
    inherited: state.inherited ?? {},
  })
  server.use(
    http.get(`${API}/me/settings-schemas`, () => HttpResponse.json(schemas)),
    http.get(`${API}/me/settings/${NAMESPACE}`, ({ request }) => {
      const type = new URL(request.url).searchParams.get('scope_type') ?? 'account'
      state.scopes.push(type)
      return HttpResponse.json(resolved(type))
    }),
    http.patch(`${API}/me/settings/${NAMESPACE}`, async ({ request }) => {
      const body = (await request.json()) as {
        scope_type: string
        values: Record<string, unknown>
      }
      state.patches.push(body.values)
      for (const [key, value] of Object.entries(body.values)) {
        state.values[key] = value
        state.sources[key] = body.scope_type
      }
      return HttpResponse.json(resolved(body.scope_type))
    }),
    http.delete(`${API}/me/settings/${NAMESPACE}`, ({ request }) => {
      const type = new URL(request.url).searchParams.get('scope_type')!
      state.resets.push(type)
      for (const [key, above] of Object.entries(state.inherited ?? {})) {
        state.values[key] = above.value
        state.sources[key] = above.source
      }
      return HttpResponse.json(resolved(type))
    }),
  )
  return state
}

const defaults = (): Resolved => ({
  values: { compact: false, greeting: 'casual', countdown_steps: 3 },
  sources: { compact: 'default', greeting: 'default', countdown_steps: 'default' },
})

const section: SettingsSectionContribution = {
  id: 'template',
  level: 'account',
  title: () => 'Template',
  order: 1,
  namespace: NAMESPACE,
}

test('controls are generated from the JSON Schema and use the field messages', async () => {
  backend(defaults())
  renderWithQuery(<NamespaceForm namespace={NAMESPACE} level="account" />)

  expect(await screen.findByRole('switch', { name: 'Compact task list' })).not.toBeChecked()
  expect(screen.getByRole('button', { name: 'Casual' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('button', { name: 'Formal' })).toHaveAttribute('aria-pressed', 'false')
  expect(screen.getByRole('spinbutton', { name: 'Countdown steps' })).toHaveValue(3)
  // Account level has no "inherited" labels.
  expect(screen.queryByText('Default')).not.toBeInTheDocument()
})

test('changes are merged into one request and the section shows Saving… then Saved', async () => {
  const store = backend(defaults())
  renderWithQuery(<SectionFrame section={section} />)

  await userEvent.click(await screen.findByRole('switch', { name: 'Compact task list' }))
  await userEvent.click(screen.getByRole('button', { name: 'Formal' }))
  expect(store.patches).toEqual([])

  expect(await screen.findByText('Saved')).toBeInTheDocument()
  expect(store.patches).toEqual([{ compact: true, greeting: 'formal' }])
  expect(screen.getByRole('switch', { name: 'Compact task list' })).toBeChecked()
})

test('a value outside the allowed range is flagged and never sent', async () => {
  const store = backend(defaults())
  renderWithQuery(<NamespaceForm namespace={NAMESPACE} level="account" />)

  const input = await screen.findByRole('spinbutton', { name: 'Countdown steps' })
  await userEvent.clear(input)
  await userEvent.type(input, '99')
  expect(await screen.findByRole('alert')).toHaveTextContent('Enter a number from 1 to 20.')
  // Screen readers hear it with the field.
  expect(input).toBeInvalid()
  expect(input).toHaveAccessibleDescription(/Enter a number from 1 to 20\./)

  await userEvent.clear(input)
  await userEvent.type(input, '7')
  await waitFor(() => expect(store.patches).toEqual([{ countdown_steps: 7 }]))
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('a change still waiting for its delay is sent when the form goes away', async () => {
  const store = backend(defaults())
  const { unmount } = renderWithQuery(<NamespaceForm namespace={NAMESPACE} level="account" />)

  await userEvent.click(await screen.findByRole('switch', { name: 'Compact task list' }))
  unmount()
  await waitFor(() => expect(store.patches).toEqual([{ compact: true }]))
})

test('a server error shows a retry that sends the same change again', async () => {
  const store = backend(defaults())
  let fail = true
  server.use(
    http.patch(`${API}/me/settings/${NAMESPACE}`, async ({ request }) => {
      const body = (await request.json()) as { values: Record<string, unknown> }
      if (fail) return HttpResponse.error()
      store.patches.push(body.values)
      return HttpResponse.json({
        namespace: NAMESPACE,
        scope_type: 'account',
        scope_id: null,
        values: { ...store.values, ...body.values },
        sources: { ...store.sources, compact: 'account' },
        inherited: {},
      })
    }),
  )
  renderWithQuery(<SectionFrame section={section} />)

  await userEvent.click(await screen.findByRole('switch', { name: 'Compact task list' }))
  const retry = await screen.findByRole('button', { name: 'Retry' })
  expect(screen.getByText("Couldn't save")).toBeInTheDocument()

  fail = false
  await userEvent.click(retry)
  expect(await screen.findByText('Saved')).toBeInTheDocument()
  expect(store.patches).toEqual([{ compact: true }])
})

/** A Program that uses the account's settings, or has the values of `own` here. */
const scoped = (own: Record<string, unknown> = {}): Resolved => ({
  values: { compact: false, greeting: 'casual', countdown_steps: 3, ...own },
  sources: {
    compact: 'account',
    greeting: 'account',
    countdown_steps: 'default',
    ...Object.fromEntries(Object.keys(own).map((key) => [key, 'program'])),
  },
  inherited: {
    compact: { value: false, source: 'account' },
    greeting: { value: 'casual', source: 'account' },
    countdown_steps: { value: 3, source: 'default' },
  },
})
const OWN = { compact: true, greeting: 'formal', countdown_steps: 5 }

const mountScoped = () =>
  renderWithQuery(
    <NamespaceForm
      namespace={NAMESPACE}
      level="program"
      scope={{ kind: 'program', programId: 'p1' }}
    />,
  )
const follow = () => screen.findByRole('switch', { name: 'Use global settings' })
const compact = () => screen.getByRole('switch', { name: 'Compact task list' })
const mountScopedSection = () =>
  renderWithQuery(
    <SectionFrame
      section={{ ...section, level: 'program' }}
      scope={{ kind: 'program', programId: 'p1' }}
    />,
  )
const serverError = () =>
  HttpResponse.json(
    { error: { code: 'common.internal', params: {}, request_id: 'r' } },
    { status: 500 },
  )

test('using the settings of the level above shows them, not to be changed here', async () => {
  const store = backend(scoped())
  mountScoped()
  expect(await follow()).toBeChecked()
  expect(compact()).toHaveAttribute('aria-disabled', 'true')
  expect(screen.getByRole('button', { name: 'Casual' })).toBeDisabled()
  expect(screen.getByRole('spinbutton', { name: 'Countdown steps' })).toBeDisabled()
  await userEvent.click(compact())
  expect(compact()).not.toBeChecked()
  expect(store.scopes).toEqual(['program'])
  expect(store.patches).toEqual([])
})

test('switched off, the values so far become this level’s own to change', async () => {
  const store = backend(scoped())
  mountScoped()
  await userEvent.click(await follow())
  // All at once, so a later change above no longer reaches some of them.
  await waitFor(() =>
    expect(store.patches).toEqual([{ compact: false, greeting: 'casual', countdown_steps: 3 }]),
  )
  await waitFor(() => expect(compact()).not.toHaveAttribute('aria-disabled', 'true'))
  expect(await follow()).not.toBeChecked()
  await userEvent.click(compact())
  await waitFor(() => expect(store.patches.at(-1)).toEqual({ compact: true }))
})

test('switched on, every value set here is removed at once', async () => {
  const store = backend(scoped(OWN))
  mountScoped()
  expect(await follow()).not.toBeChecked()
  expect(compact()).toBeChecked()
  await userEvent.click(await follow())
  await waitFor(() => expect(store.resets).toEqual(['program']))
  await waitFor(() => expect(screen.getByRole('spinbutton')).toHaveValue(3))
  expect(compact()).not.toBeChecked()
  expect(await follow()).toBeChecked()
})

test('switching on fails as a whole: the switch goes back and nothing else changed', async () => {
  const store = backend(scoped(OWN))
  server.use(
    http.delete(`${API}/me/settings/${NAMESPACE}`, () => HttpResponse.error(), { once: true }),
  )
  mountScoped()
  await userEvent.click(await follow())
  await waitFor(async () => expect(await follow()).toBeEnabled())
  expect(await follow()).not.toBeChecked()
  expect(compact()).toBeChecked()
  expect(store.resets).toEqual([])
})

test('fields without a value here say so, until a change gives them theirs too', async () => {
  // As Sem leaves it, which sets one field at a time.
  const store = backend(scoped({ compact: true }))
  mountScoped()
  expect(await follow()).not.toBeChecked()
  expect(screen.getAllByText('Still uses global settings')).toHaveLength(2)
  expect(compact().closest('[data-settings-row]')).not.toHaveTextContent('Still uses')
  await userEvent.click(screen.getByRole('button', { name: 'Formal' }))
  await waitFor(() => expect(store.patches).toEqual([{ countdown_steps: 3, greeting: 'formal' }]))
  await waitFor(() => expect(screen.queryByText('Still uses global settings')).toBeNull())
})

test('switching on drops a value that failed to save, with its Retry, and never sends it again', async () => {
  const store = backend(scoped({ ...OWN, compact: false }))
  server.use(http.patch(`${API}/me/settings/${NAMESPACE}`, serverError, { once: true }))
  mountScopedSection()
  await follow()
  await userEvent.click(compact())
  expect(await screen.findByText("Couldn't save")).toBeInTheDocument()

  await userEvent.click(await follow())
  await waitFor(() => expect(store.resets).toHaveLength(1))
  await waitFor(async () => expect(await follow()).toBeEnabled())
  // Nothing is left for Retry to send.
  expect(screen.queryByText("Couldn't save")).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  await userEvent.click(await follow())
  await waitFor(() =>
    expect(store.patches).toEqual([{ compact: false, greeting: 'casual', countdown_steps: 3 }]),
  )
})

test('switching on that fails still saves the change that had not been sent', async () => {
  const store = backend(scoped(OWN))
  server.use(http.delete(`${API}/me/settings/${NAMESPACE}`, serverError, { once: true }))
  mountScopedSection()
  await follow()
  await userEvent.click(compact())
  await userEvent.click(await follow())
  await waitFor(() => expect(store.patches).toEqual([{ compact: false }]))
  expect(await follow()).not.toBeChecked()
  expect(compact()).not.toBeChecked()
})

test('a save failing while switching on keeps the changes made after it for Retry', async () => {
  const store = backend(scoped(OWN))
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => (release = resolve))
  let sent = false
  server.use(
    http.patch(
      `${API}/me/settings/${NAMESPACE}`,
      async () => {
        sent = true
        await gate
        return serverError()
      },
      { once: true },
    ),
  )
  mountScopedSection()
  await follow()
  await userEvent.click(compact())
  await waitFor(() => expect(sent).toBe(true))
  await userEvent.click(screen.getByRole('button', { name: 'Casual' }))
  await userEvent.click(await follow())
  release()
  await waitFor(() => expect(store.patches).toEqual([{ compact: false, greeting: 'casual' }]))
  expect(store.resets).toEqual([])
})

test('a page without the scope the level needs renders nothing and asks for nothing', async () => {
  const store = backend(defaults())
  const { container } = renderWithQuery(<NamespaceForm namespace={NAMESPACE} level="term" />)
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(container).toBeEmptyDOMElement()
  expect(store.scopes).toEqual([])
})

test('switching on waits for a save that is still running, so the reset is applied last', async () => {
  const store = backend(scoped(OWN))
  const order: string[] = []
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => (release = resolve))
  const answer = (from: Resolved) =>
    HttpResponse.json({
      namespace: NAMESPACE,
      scope_type: 'program',
      scope_id: 'p1',
      inherited: {},
      ...from,
    })
  server.use(
    http.patch(`${API}/me/settings/${NAMESPACE}`, async ({ request }) => {
      const body = (await request.json()) as { values: Record<string, unknown> }
      order.push(`patch ${JSON.stringify(body.values)}`)
      await gate
      return answer(scoped({ ...OWN, ...body.values }))
    }),
    http.delete(`${API}/me/settings/${NAMESPACE}`, () => {
      order.push('reset')
      return answer(scoped())
    }),
  )
  mountScoped()
  await follow()
  await userEvent.click(compact())
  await waitFor(() => expect(order).toHaveLength(1)) // the save is in flight
  await userEvent.click(await follow())
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(order).toEqual(['patch {"compact":false}']) // the reset has not raced ahead
  release()
  await waitFor(() => expect(order.slice(1)).toEqual(['reset']))
  expect(store.patches).toEqual([])
})
