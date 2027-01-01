import 'fake-indexeddb/auto'
import { renderHook, waitFor } from '@testing-library/react'
import { createStore, keys } from 'idb-keyval'
import { delay, http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { API, newQueryClient, server } from '@/test-utils'
import { QueryClientProvider } from '@tanstack/react-query'
import {
  claimKeptQueries,
  forgetKeptQueries,
  installKeptQueries,
  loadKeptQueries,
} from '@/app/kept-queries'
import { flushUiPrefs, prefetchUiPrefs } from '@/app/ui-pref'
import { usePomodoroStatus } from './status'

/** The cards that were removed; every other card the timer asks about still exists. */
let removed: Set<string>

beforeEach(() => {
  removed = new Set()
  server.use(
    http.get(`${API}/layouts/cards/:id/settings`, ({ params }) =>
      removed.has(String(params.id))
        ? HttpResponse.json({ error: { code: 'common.not_found' } }, { status: 404 })
        : HttpResponse.json({ instance_id: params.id, card_id: 'pomodoro.timer', settings: {} }),
    ),
  )
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-15T12:00:00Z') })
})
afterEach(() => vi.useRealTimers())

const phase = 25 * 60_000

/** Every value written to the UI state. */
let written: [string, unknown][]

function withStored(items: Record<string, unknown>) {
  written = []
  server.use(
    http.post(`${API}/me/ui-state\\:get`, () => HttpResponse.json({ items })),
    http.put(`${API}/me/ui-state/:key`, async ({ params, request }) => {
      written.push([String(params.key), ((await request.json()) as { value: unknown }).value])
      return HttpResponse.json({})
    }),
  )
  const client = newQueryClient()
  return {
    client,
    ...renderHook(() => usePomodoroStatus(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    }),
  }
}

const base = {
  mode: 'focus',
  endsAt: null,
  remainingMs: null,
  phaseMs: phase,
  cycleIndex: 0,
  sessionStartedAt: null,
  activeMs: 0,
  runStartedAt: null,
}

test('there is no status line while no timer was started', () => {
  const { result } = withStored({})
  expect(result.current).toBeNull()
})

test('a running timer shows its mode and time left and links back to its page', async () => {
  const { result } = withStored({
    'pomodoro.active': { instanceId: 'i1', path: '/p/p1' },
    'pomodoro.i1': { ...base, status: 'running', endsAt: Date.now() + 10 * 60_000 },
  })
  await waitFor(() => expect(result.current).not.toBeNull())
  expect(result.current?.label).toBe('Focus 10:00')
  expect(result.current?.to).toBe('/p/p1')
  expect(result.current?.progress).toBe(60)
})

test('a paused timer stays in the status line', async () => {
  const { result } = withStored({
    'pomodoro.active': { instanceId: 'i1', path: '/p/p1' },
    'pomodoro.i1': { ...base, status: 'paused', remainingMs: 5 * 60_000 },
  })
  await waitFor(() => expect(result.current).not.toBeNull())
  expect(result.current?.label).toContain('Focus 05:00')
  expect(result.current?.label).toContain('paused')
})

test('an idle timer is not shown', async () => {
  const { result } = withStored({
    'pomodoro.active': { instanceId: 'i1', path: '/p/p1' },
    'pomodoro.i1': { ...base, status: 'idle' },
  })
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(result.current).toBeNull()
})

test('a phase that ran out while the card was off screen is ended and recorded here', async () => {
  const recorded: Record<string, unknown>[] = []
  server.use(
    http.post(`${API}/pomodoro/sessions`, async ({ request }) => {
      recorded.push((await request.json()) as Record<string, unknown>)
      return HttpResponse.json({ id: 's1', duplicate: false })
    }),
  )
  const startedAt = Date.now() - 26 * 60_000
  const { result } = withStored({
    'pomodoro.active': {
      instanceId: 'i1',
      path: '/p/p1',
      runtime: {
        courseId: null,
        sound: false,
        notify: false,
        config: {
          focus_min: 25,
          short_break_min: 5,
          long_break_min: 15,
          long_break_every: 4,
          auto_start_next: false,
        },
      },
    },
    'pomodoro.i1': {
      ...base,
      status: 'running',
      endsAt: Date.now() - 60_000,
      sessionStartedAt: startedAt,
      runStartedAt: startedAt,
    },
  })
  await waitFor(() => expect(recorded).toHaveLength(1))
  expect(recorded[0]).toMatchObject({ instance_id: 'i1', mode: 'focus', duration_sec: 1500 })
  // The break was not set to start by itself, so nothing is left running to show.
  await waitFor(() => expect(result.current).toBeNull())
})

test('a session whose record fails on the server is tried again', async () => {
  let attempts = 0
  server.use(
    http.post(`${API}/pomodoro/sessions`, () => {
      attempts += 1
      if (attempts === 1) {
        return HttpResponse.json({ error: { code: 'unknown', params: {} } }, { status: 503 })
      }
      return HttpResponse.json({ id: 's1', duplicate: false })
    }),
  )
  const startedAt = Date.now() - 26 * 60_000
  withStored({
    'pomodoro.active': {
      instanceId: 'i2',
      path: '/p/p1',
      runtime: {
        courseId: null,
        sound: false,
        notify: false,
        config: {
          focus_min: 25,
          short_break_min: 5,
          long_break_min: 15,
          long_break_every: 4,
          auto_start_next: false,
        },
      },
    },
    'pomodoro.i2': {
      ...base,
      status: 'running',
      endsAt: Date.now() - 60_000,
      sessionStartedAt: startedAt,
      runStartedAt: startedAt,
    },
  })
  await waitFor(() => expect(attempts).toBe(2))
})

test('a timer kept from the last visit is not ended here: reset on another device since', async () => {
  const runtime = {
    courseId: null,
    sound: false,
    notify: false,
    config: {
      focus_min: 25,
      short_break_min: 5,
      long_break_min: 15,
      long_break_every: 4,
      auto_start_next: false,
    },
  }
  const startedAt = Date.now()
  const running = {
    'pomodoro.active': { instanceId: 'i9', path: '/p/p1', runtime },
    'pomodoro.i9': {
      ...base,
      status: 'running',
      endsAt: startedAt + phase,
      sessionStartedAt: startedAt,
      runStartedAt: startedAt,
    },
  }
  const writes: string[] = []
  let answer: Record<string, unknown> = running
  let release = () => {}
  let held: Promise<void> | null = null
  server.use(
    http.post(`${API}/me/ui-state\\:get`, async () => {
      await held
      return HttpResponse.json({ items: answer })
    }),
    http.put(`${API}/me/ui-state/:key`, ({ params }) => {
      writes.push(`put ${String(params.key)}`)
      return HttpResponse.json({})
    }),
    http.post(`${API}/pomodoro/sessions`, () => {
      writes.push('record')
      return HttpResponse.json({ id: 's1', duplicate: false })
    }),
  )
  /** One opening of the app, as the signed-in layout starts it. */
  function open() {
    const client = newQueryClient()
    installKeptQueries(client, [])
    void loadKeptQueries()
    void claimKeptQueries('u1', client)
    void prefetchUiPrefs(client, ['pomodoro.'])
    const hook = renderHook(() => usePomodoroStatus(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    })
    return { ...hook, client }
  }
  try {
    // Started here: the running timer is kept for the next visit.
    const first = open()
    await waitFor(() => expect(first.result.current?.label).toBe('Focus 25:00'))
    await waitFor(async () => {
      const all = await keys(createStore('semestra-kept-queries', 'queries'))
      expect(all).toContain('value-ui-state')
    })
    first.unmount()

    // Reset on the phone; the laptop opens again after the phase would have ended.
    answer = { 'pomodoro.active': null, 'pomodoro.i9': { ...base, status: 'idle' } }
    held = new Promise<void>((resolve) => (release = resolve))
    vi.setSystemTime(startedAt + phase + 60_000)
    const again = open()
    // The kept timer shows until the server answers...
    await waitFor(() => expect(again.result.current?.label).toBe('Focus 00:00'))
    release()
    await waitFor(() => expect(again.result.current).toBeNull())
    // ...but nothing ends it: no session recorded, no state written over the reset.
    await flushUiPrefs(again.client)
    await waitFor(() => expect(again.client.isMutating()).toBe(0))
    expect(writes).toEqual([])
  } finally {
    await forgetKeptQueries()
  }
})

test('the timer of a removed card leaves the sidebar, and is forgotten', async () => {
  const { result, client } = withStored({
    'pomodoro.active': { instanceId: 'i1', path: '/p/p1' },
    'pomodoro.i1': { ...base, status: 'paused', remainingMs: 10 * 60_000 },
  })
  await waitFor(() => expect(result.current).not.toBeNull())
  removed.add('i1')
  // What `layouts.card.deleted` does (`app/host/realtime.ts`).
  await client.invalidateQueries({ queryKey: [{ _id: 'layoutsCardGetSettings' }] })
  await waitFor(() => expect(result.current).toBeNull())
  await flushUiPrefs(client)
  expect(written).toContainEqual(['pomodoro.active', null])
})

test('a phase that ran out on a card since removed records nothing, and the timer is forgotten', async () => {
  const recorded: unknown[] = []
  server.use(
    http.post(`${API}/pomodoro/sessions`, async ({ request }) => {
      recorded.push(await request.json())
      return HttpResponse.json({ error: { code: 'common.not_found' } }, { status: 404 })
    }),
  )
  server.use(
    // The card's answer arrives after the timer has been read.
    http.get(`${API}/layouts/cards/:id/settings`, async () => {
      await delay(100)
      return HttpResponse.json({ error: { code: 'common.not_found' } }, { status: 404 })
    }),
  )
  const startedAt = Date.now() - 26 * 60_000
  const config = {
    focus_min: 25,
    short_break_min: 5,
    long_break_min: 15,
    long_break_every: 4,
    auto_start_next: false,
  }
  const { result, client } = withStored({
    'pomodoro.active': {
      instanceId: 'i9',
      path: '/p/p1',
      runtime: { courseId: null, sound: false, notify: false, config },
    },
    'pomodoro.i9': {
      ...base,
      status: 'running',
      endsAt: Date.now() - 60_000,
      sessionStartedAt: startedAt,
      runStartedAt: startedAt,
    },
  })
  await waitFor(() => expect(written).toContainEqual(['pomodoro.active', null]))
  // Long enough for a record that should not be sent to arrive.
  await new Promise((resolve) => setTimeout(resolve, 200))
  await flushUiPrefs(client)
  expect(recorded).toEqual([])
  expect(written.filter(([key]) => key === 'pomodoro.active').at(-1)?.[1]).toBeNull()
  expect(result.current).toBeNull()
})
