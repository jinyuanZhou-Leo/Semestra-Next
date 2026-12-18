import { CancelledError } from '@tanstack/react-query'
import { isNotFound, isRedirect } from '@tanstack/react-router'
import { ApiError } from './api'
import { isLoadFailure } from './extensions'
import { MISSING_CHUNK } from './reload-once'

/** What a browser's `fetch` fails with when the network is down or the server cannot be reached. */
const NETWORK_FAILURE = /^(Failed to fetch|Load failed|NetworkError when attempting to fetch)/

/**
 * Whether `error` is an expected failure, not a bug: an answer the user is shown (an API error
 * below 500, which includes no connection: status 0), a request that was cancelled, code that
 * could not be downloaded (offline, or a chunk replaced by a deploy, which the app reloads for),
 * and the router's own `notFound()`/`redirect()` that error boundaries see.
 */
export function isExpectedFailure(error: unknown): boolean {
  if (error instanceof ApiError) return error.status < 500
  if (error instanceof CancelledError || isNotFound(error) || isRedirect(error)) return true
  if (isLoadFailure(error)) return true
  if (error instanceof DOMException && error.name === 'AbortError') return true
  const message = error instanceof Error ? error.message : ''
  return (
    MISSING_CHUNK.test(message) || (error instanceof TypeError && NETWORK_FAILURE.test(message))
  )
}
