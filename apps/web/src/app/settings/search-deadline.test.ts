import { QueryClient } from '@tanstack/react-query'
import { Settings2 } from 'lucide-react'
import { afterEach, expect, test, vi } from 'vitest'
import { SHORT_WAIT_MS } from '@/lib/short-wait'
import { type SettingsSectionContribution, preloadable } from '../extensions'
import { namespaceQueries } from './namespace-queries'
import { loadSearchData } from './search'

afterEach(() => {
  vi.useRealTimers()
})

test('reads that come one after another still end within one SHORT_WAIT_MS together', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const queryClient = new QueryClient()
  queryClient.setQueryData(namespaceQueries('', { scope_type: 'account' }).schemas.queryKey, {
    items: [],
  })
  // The section's check answers just before the cap; its row's check, asked only then, never
  // does (a slow server, or offline).
  const section: SettingsSectionContribution = {
    id: 'probe',
    level: 'account',
    group: 'preferences',
    title: () => 'Probe',
    icon: Settings2,
    order: 1,
    component: preloadable(async () => ({ default: () => null })),
    available: () => new Promise((resolve) => setTimeout(() => resolve(true), SHORT_WAIT_MS - 100)),
    search: async () => [
      { id: 'row', label: () => 'Row', available: () => new Promise<boolean>(() => undefined) },
    ],
  }
  let data: Awaited<ReturnType<typeof loadSearchData>> | undefined
  void loadSearchData([section], {} as never, queryClient).then((loaded) => {
    data = loaded
  })

  await vi.advanceTimersByTimeAsync(SHORT_WAIT_MS)
  // Not known: shown, so nothing is left out.
  expect(data?.hidden).toEqual(new Set())
})
