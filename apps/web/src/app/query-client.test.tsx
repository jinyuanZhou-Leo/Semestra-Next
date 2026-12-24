import {
  academicsProgramListOptions,
  accountProfileUpdateMutation,
} from '@semestra/api-client/react-query'
import {
  MutationObserver,
  QueryClientProvider,
  onlineManager,
  useQuery,
} from '@tanstack/react-query'
import { render, renderHook, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { expect, onTestFinished, test } from 'vitest'
import { installApp, removeApp } from '@/modules/desktop/test-app'
import { API, newQueryClient, server, user } from '@/test-utils'

function programs() {
  const log = { reads: 0 }
  server.use(
    http.get(`${API}/programs`, () => {
      log.reads += 1
      return HttpResponse.json({ items: [] })
    }),
  )
  return log
}

test('data a loader prefetched is not fetched again when the page mounts', async () => {
  const log = programs()
  const queryClient = newQueryClient()
  await queryClient.prefetchQuery(academicsProgramListOptions())
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  const { result } = renderHook(() => useQuery(academicsProgramListOptions()), { wrapper })
  await waitFor(() => expect(result.current.isSuccess).toBe(true))
  expect(log.reads).toBe(1)
})

test('an invalidation (an SSE event) still refetches fresh data', async () => {
  const log = programs()
  const queryClient = newQueryClient()
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  const { result } = renderHook(() => useQuery(academicsProgramListOptions()), { wrapper })
  await waitFor(() => expect(result.current.isSuccess).toBe(true))
  await queryClient.invalidateQueries()
  expect(log.reads).toBe(2)
})

/** The programs list, answered only once the test lets it through. */
function heldPrograms() {
  const log = { reads: 0, aborted: 0 }
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  server.use(
    http.get(`${API}/programs`, async ({ request }) => {
      log.reads += 1
      request.signal.addEventListener('abort', () => (log.aborted += 1))
      await held
      return HttpResponse.json({ items: [] })
    }),
  )
  return { log, release }
}

function Page({ name, cancel = false }: { name: string; cancel?: boolean }) {
  const { data } = useQuery({
    ...academicsProgramListOptions(),
    meta: cancel ? { cancelWhenUnused: true } : undefined,
  })
  return <p>{data ? `${name}: ${data.items.length} programs` : `${name}: loading`}</p>
}

// Review 2026-12-16 (V1 §3): the old page unmounts before the new one mounts, so a request only
// the old page read lost its last reader in between; it was aborted and the new page sent it again.
test('a request keeps going when the page reading it is replaced by one reading the same', async () => {
  const { log, release } = heldPrograms()
  const queryClient = newQueryClient()
  const view = render(
    <QueryClientProvider client={queryClient}>
      <Page key="today" name="Today" />
    </QueryClientProvider>,
  )
  await waitFor(() => expect(log.reads).toBe(1))
  view.rerender(
    <QueryClientProvider client={queryClient}>
      <Page key="tasks" name="Tasks" />
    </QueryClientProvider>,
  )
  release()
  expect(await screen.findByText('Tasks: 0 programs')).toBeInTheDocument()
  expect(log).toEqual({ reads: 1, aborted: 0 })
})

test('a query that asks for it is cancelled when nothing reads it anymore', async () => {
  const { log, release } = heldPrograms()
  const queryClient = newQueryClient()
  const view = render(
    <QueryClientProvider client={queryClient}>
      <Page name="Search" cancel />
    </QueryClientProvider>,
  )
  await waitFor(() => expect(log.reads).toBe(1))
  view.unmount()
  await waitFor(() => expect(log.aborted).toBe(1))
  release()
})

// Review of #754: without this, a request outlived the test that made it and reached the next
// test's handlers; signing out (`clear()`) stops the previous account's requests the same way.
test('a request stops when its query leaves the cache', async () => {
  const { log, release } = heldPrograms()
  const queryClient = newQueryClient()
  render(
    <QueryClientProvider client={queryClient}>
      <Page name="Today" />
    </QueryClientProvider>,
  )
  await waitFor(() => expect(log.reads).toBe(1))
  queryClient.removeQueries()
  await waitFor(() => expect(log.aborted).toBe(1))
  release()
})

/** Saves something while the computer is offline. */
function saveOffline() {
  server.use(http.patch(`${API}/account/profile`, () => HttpResponse.json(user)))
  onTestFinished(() => onlineManager.setOnline(true))
  onlineManager.setOnline(false)
  const queryClient = newQueryClient()
  queryClient.mount()
  onTestFinished(() => queryClient.unmount())
  const save = new MutationObserver(queryClient, accountProfileUpdateMutation())
  void save.mutate({ body: { display_name: 'Ada' } })
  return { queryClient, saved: () => save.getCurrentResult() }
}

test('offline, the desktop app still saves, and a read that failed is tried again', async () => {
  installApp()
  onTestFinished(removeApp)
  const { queryClient, saved } = saveOffline()
  await waitFor(() => expect(saved().status).toBe('success'))

  let reads = 0
  server.use(
    http.get(`${API}/programs`, () => {
      reads += 1
      return reads === 1 ? HttpResponse.error() : HttpResponse.json({ items: [] })
    }),
  )
  await queryClient.fetchQuery({ ...academicsProgramListOptions(), retry: 1, retryDelay: 0 })
  expect(reads).toBe(2)
})

test('offline, a save in a browser waits for the network to come back', async () => {
  const { saved } = saveOffline()
  await waitFor(() => expect(saved().isPaused).toBe(true))
  onlineManager.setOnline(true)
  await waitFor(() => expect(saved().status).toBe('success'))
})
