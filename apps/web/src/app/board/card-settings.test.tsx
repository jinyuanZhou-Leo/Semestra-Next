import { act, fireEvent, render, screen } from '@testing-library/react'
import { useEffect } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { API, newQueryClient, server } from '@/test-utils'
import { boardOptions, useBoard, useCardSettings } from './queries'

// The card settings hook as a card uses it (M10 §5.2): the card reads its settings from the board,
// changes them from inside, and the host saves them after the card's delay.

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => {
  server.resetHandlers()
  vi.useRealTimers()
  vi.restoreAllMocks()
})
afterAll(() => server.close())

type Settings = { text: string; other: number }
const REF = { scope_type: 'term', scope_id: 't1' } as const
const DELAY = 100

/** What reached the server, and a way to answer each request when the test chooses. */
let requests: { settings: Settings; answer: (ok: boolean) => void }[] = []
/** `keepalive` of each save as the browser's fetch received it (msw's request drops the flag). */
let keepalives: boolean[] = []
beforeEach(() => {
  requests = []
  keepalives = []
  const realFetch = globalThis.fetch
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    if (input instanceof Request && input.method === 'PUT') keepalives.push(input.keepalive)
    return realFetch.call(globalThis, input, init)
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  server.use(
    http.put(`${API}/layouts/cards/:id/settings`, async ({ request: req }) => {
      const { settings } = (await req.json()) as { settings: Settings }
      const ok = await new Promise<boolean>((answer) => requests.push({ settings, answer }))
      return ok
        ? HttpResponse.json({ instance_id: 'n1', card_id: 'test.note', settings })
        : HttpResponse.json(
            { error: { code: 'common.internal', params: {}, request_id: 'r' } },
            { status: 500 },
          )
    }),
    // A failed save refetches the board.
    http.get(`${API}/layouts/boards/term/t1`, () =>
      HttpResponse.json(board({ text: 'a', other: 0 })),
    ),
  )
})

function board(settings: Settings) {
  return {
    ...REF,
    customized: true,
    updated_at: null,
    cards: [{ instance_id: 'n1', card_id: 'test.note', size: 'm', x: 0, y: 0, settings }],
  }
}

function NoteCard({ settings }: { settings: Settings }) {
  const { value, update, status } = useCardSettings('n1', settings, { delayMs: DELAY })
  return (
    <div>
      <output aria-label="text">{value.text}</output>
      <output aria-label="other">{value.other}</output>
      <output aria-label="status">{status}</output>
      <button type="button" onClick={() => update({ text: `${value.text}!` })}>
        Type
      </button>
      <button type="button" onClick={() => update({ other: value.other + 1 })}>
        Count
      </button>
    </div>
  )
}

/** How many times the card's functions changed identity (1: never after the first render). */
let identities: unknown[] = []
function Identities({ settings }: { settings: Settings }) {
  const { update, save } = useCardSettings('n1', settings, { delayMs: DELAY })
  useEffect(() => {
    identities.push([update, save])
  }, [update, save])
  return null
}

/** The card's settings dialog: a second hook of the same card, saving the settings it opened with. */
function SettingsDialog() {
  const opened: Settings = { text: 'a', other: 0 }
  const { save, status } = useCardSettings('n1', opened)
  return (
    <div>
      <output aria-label="dialog status">{status}</output>
      <button type="button" onClick={() => void save({ ...opened, other: 9 }).catch(() => {})}>
        Save
      </button>
    </div>
  )
}

/** The card as the host shows it: its settings come from the cached board. */
function Host({ shown = true, dialog = false }: { shown?: boolean; dialog?: boolean }) {
  const settings = useBoard(REF).data?.cards[0]?.settings as Settings | undefined
  if (!shown || !settings) return null
  return (
    <>
      <NoteCard settings={settings} />
      <Identities settings={settings} />
      {dialog ? <SettingsDialog /> : null}
    </>
  )
}

function renderCard({ dialog = false }: { dialog?: boolean } = {}) {
  identities = []
  const queryClient = newQueryClient()
  queryClient.setQueryData(boardOptions(REF).queryKey, board({ text: 'a', other: 0 }) as never)
  const view = render(
    <QueryClientProvider client={queryClient}>
      <Host dialog={dialog} />
    </QueryClientProvider>,
  )
  const setShown = (shown: boolean) =>
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <Host shown={shown} dialog={dialog} />
      </QueryClientProvider>,
    )
  const cached = () => queryClient.getQueryData(boardOptions(REF).queryKey)?.cards[0]?.settings
  return { queryClient, setShown, cached }
}

/** Presses a button of the card. */
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const shown = (name: string) => screen.getByRole('status', { name }).textContent
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
/**
 * Waits for `check` to pass. TanStack Query hands its work on with `setTimeout(0)`, which the fake
 * timers hold: each try runs what is due now, and no more.
 */
const until = (check: () => void) =>
  vi.waitFor(async () => {
    await wait(0)
    check()
  })
/** The `i`th request to reach the server. */
function request(i: number) {
  const found = requests[i]
  if (!found) throw new Error(`request ${i} has not arrived`)
  return found
}
/** Waits for the `n`th request to reach the server. */
const arrived = (n: number) => until(() => expect(requests).toHaveLength(n))

test('a change shows at once and is saved whole after the delay, once', async () => {
  const { cached } = renderCard()
  press('Type')
  press('Type')
  expect(shown('text')).toBe('a!!')
  await wait(DELAY - 1)
  expect(requests).toHaveLength(0)
  await wait(1)
  await arrived(1)
  // The backend replaces the whole object: the field not changed goes along.
  expect(request(0).settings).toEqual({ text: 'a!!', other: 0 })
  expect(cached()).toEqual({ text: 'a!!', other: 0 })
  expect(shown('status')).toBe('saving')
  await act(async () => request(0).answer(true))
  await until(() => expect(shown('status')).toBe('idle'))
  expect(shown('text')).toBe('a!!')
})

test('a failed save takes its change back and reports an error', async () => {
  const { cached } = renderCard()
  press('Type')
  await wait(DELAY)
  await arrived(1)
  await act(async () => request(0).answer(false))
  await until(() => expect(shown('status')).toBe('error'))
  expect(shown('text')).toBe('a')
  expect(cached()).toEqual({ text: 'a', other: 0 })
})

test('a change made while a save fails is kept and sent on its own', async () => {
  renderCard()
  press('Type')
  await wait(DELAY)
  await arrived(1)
  // The user goes on while the first request is still out.
  press('Count')
  await act(async () => request(0).answer(false))
  await until(() => expect(shown('text')).toBe('a'))
  expect(shown('other')).toBe('1')
  await wait(DELAY)
  await arrived(2)
  expect(request(1).settings).toEqual({ text: 'a', other: 1 })
})

test('saves go one at a time, and a change waiting behind one stays shown when it succeeds', async () => {
  renderCard()
  press('Count')
  await wait(DELAY)
  await arrived(1)
  // A second change's delay runs out while the first request is still out: it waits behind it.
  press('Count')
  await wait(DELAY)
  expect(requests).toHaveLength(1)
  await act(async () => request(0).answer(true))
  await arrived(2)
  expect(request(1).settings).toEqual({ text: 'a', other: 2 })
  expect(shown('other')).toBe('2')
  expect(shown('status')).toBe('saving')
  await act(async () => request(1).answer(true))
  await until(() => expect(shown('status')).toBe('idle'))
  expect(shown('other')).toBe('2')
})

test('a change still waiting is sent when the card goes away', async () => {
  const { setShown } = renderCard()
  press('Type')
  setShown(false)
  await arrived(1)
  expect(request(0).settings).toEqual({ text: 'a!', other: 0 })
  expect(keepalives).toEqual([false])
})

test('a change still waiting is sent when the page is hidden, and only then', async () => {
  renderCard()
  press('Type')
  await wait(DELAY - 1)
  expect(requests).toHaveLength(0)
  fireEvent(window, new Event('pagehide'))
  await arrived(1)
  expect(request(0).settings).toEqual({ text: 'a!', other: 0 })
  // The browser may cancel an ordinary request when the page goes away.
  expect(keepalives).toEqual([true])
  await wait(DELAY)
  expect(requests).toHaveLength(1)
})

test('a change too big for the page-wide keepalive budget is sent as an ordinary request', async () => {
  const { queryClient } = renderCard()
  // 22,000 characters, but about 66 KB in UTF-8: over the budget.
  const big = '中'.repeat(22_000)
  act(() => {
    queryClient.setQueryData(boardOptions(REF).queryKey, board({ text: big, other: 0 }) as never)
  })
  await until(() => expect(shown('other')).toBe('0'))
  press('Type')
  fireEvent(window, new Event('pagehide'))
  await arrived(1)
  expect(request(0).settings.text).toBe(`${big}!`)
  expect(keepalives).toEqual([false])
})

test('a change not saved yet stays shown over a newer board from the server', async () => {
  const { queryClient } = renderCard()
  press('Type')
  act(() => {
    queryClient.setQueryData(boardOptions(REF).queryKey, board({ text: 'b', other: 5 }) as never)
  })
  await until(() => expect(shown('other')).toBe('5'))
  expect(shown('text')).toBe('a!')
  // Taking the new settings does not send the change before its delay.
  expect(requests).toHaveLength(0)
  await wait(DELAY)
  await arrived(1)
  // Sent merged into the settings last received.
  expect(request(0).settings).toEqual({ text: 'a!', other: 5 })
})

test('a change whose delay runs out while an earlier save is out carries that save, and retries it if it fails', async () => {
  renderCard()
  press('Type')
  await wait(DELAY)
  await arrived(1)
  // The second change's delay runs out while the first request is still out: it waits behind it,
  // built with the first change in it.
  press('Count')
  await wait(DELAY)
  expect(requests).toHaveLength(1)
  await act(async () => request(0).answer(false))
  await arrived(2)
  expect(request(1).settings).toEqual({ text: 'a!', other: 1 })
  // The first change is retried, not lost; the failure counts only until that save succeeds.
  expect(shown('status')).toBe('saving')
  expect(shown('text')).toBe('a!')
  await act(async () => request(1).answer(true))
  await until(() => expect(shown('status')).toBe('idle'))
  expect(shown('text')).toBe('a!')
  expect(shown('other')).toBe('1')
})

test("the card and its settings dialog agree on whether the card's settings are saving", async () => {
  renderCard({ dialog: true })
  press('Count')
  await wait(DELAY)
  await arrived(1)
  press('Save')
  await until(() => expect(shown('dialog status')).toBe('saving'))
  await act(async () => request(0).answer(true))
  await arrived(2)
  // The dialog's save is still out: both say so.
  expect(shown('status')).toBe('saving')
  expect(shown('dialog status')).toBe('saving')
  await act(async () => request(1).answer(true))
  await until(() => expect(shown('status')).toBe('idle'))
  expect(shown('dialog status')).toBe('idle')
})

test('a failed change that a later save from the settings dialog does not carry is reported', async () => {
  renderCard({ dialog: true })
  press('Type')
  await wait(DELAY)
  await arrived(1)
  // The dialog was opened before the change and saves what it showed.
  press('Save')
  await act(async () => request(0).answer(false))
  await arrived(2)
  expect(request(1).settings).toEqual({ text: 'a', other: 9 })
  await act(async () => request(1).answer(true))
  await until(() => expect(shown('status')).toBe('error'))
  expect(shown('dialog status')).toBe('idle')
  expect(shown('text')).toBe('a')
})

test("saving does not change the identity of the card's functions", async () => {
  renderCard()
  await until(() => expect(identities).toHaveLength(1))
  press('Count')
  await wait(DELAY)
  await arrived(1)
  await act(async () => request(0).answer(true))
  await until(() => expect(shown('status')).toBe('idle'))
  expect(identities).toHaveLength(1)
})
