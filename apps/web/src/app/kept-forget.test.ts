import { QueryClient } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { LOCAL_WAIT_MS } from '@/lib/local-wait'
import { claimKeptQueries, forgetKeptQueries } from './kept-store'

// A browser whose IndexedDB never answers (Safari on its first open, sometimes).
vi.stubGlobal('indexedDB', { open: () => ({}), deleteDatabase: () => ({}) })

afterEach(() => {
  vi.useRealTimers()
})

/** Whether `promise` has settled once the clock has moved `ms`. */
async function settledWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let settled = false
  void promise.then(() => (settled = true))
  await vi.advanceTimersByTimeAsync(ms)
  return settled
}

test('forgetting what is kept unless it is the next account’s waits LOCAL_WAIT_MS at most in all', async () => {
  vi.useFakeTimers()
  // Reading the owner, then deleting: both within the one wait.
  expect(await settledWithin(forgetKeptQueries('u2'), LOCAL_WAIT_MS)).toBe(true)
})

test('once this visit found IndexedDB not answering, forgetting does not wait on it', async () => {
  vi.useFakeTimers()
  // Claiming the store for the signed-in account is what decides it.
  expect(await settledWithin(claimKeptQueries('u1', new QueryClient()), LOCAL_WAIT_MS)).toBe(true)
  expect(await settledWithin(forgetKeptQueries('u2'), 0)).toBe(true)
})
