import type { PurposeStatus } from '@semestra/api-client'
import { aiStatusGetOptions } from '@semestra/api-client/react-query'
import { useQuery } from '@tanstack/react-query'

export type AiPurpose = PurposeStatus['purpose']

export const AI_PURPOSES: readonly AiPurpose[] = [
  'chat',
  'extraction',
  'vision',
  'ocr',
  'embedding',
  'title',
]

/**
 * Why a purpose can't be used now: nothing connected, nothing connected can do it (e.g. read
 * images), this month's usage reached the user's limit (M06 §7.1), or the provider serving it
 * reported a problem only the user can fix there.
 */
export type AiBlock = 'no_provider' | 'unsupported' | 'usage_limit' | 'provider_error'

export type AiStatusGetResult = {
  /** True once the server says a model serves this purpose. */
  available: boolean
  /** Still loading: treat the feature as unavailable but say nothing yet. */
  pending: boolean
  status: PurposeStatus | undefined
  /** Why it can't run now; null when it can (or while loading). */
  block: AiBlock | null
}

export function aiBlock(status: PurposeStatus | undefined): AiBlock | null {
  if (!status) return null
  if (!status.available) return status.reason === 'unsupported' ? 'unsupported' : 'no_provider'
  if (status.usage_limited) return 'usage_limit'
  return status.provider_error ? 'provider_error' : null
}

/** While the monthly AI limit holds, how often to ask whether a new month lifted it. */
const LIMIT_RECHECK_MS = 15 * 60_000

/**
 * The AI status query; the signed-in layout prefetches it so AI entry points rarely wait. Events
 * refresh it when the user changes something; a new month lifting the monthly limit has no
 * event, so while the limit holds it is asked again now and then, and on coming back to the
 * window.
 */
export function aiStatusOptions() {
  return {
    ...aiStatusGetOptions(),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    refetchInterval: (query: { state: { data?: { usage_limit?: { reached: boolean } } } }) =>
      query.state.data?.usage_limit?.reached ? LIMIT_RECHECK_MS : false,
  }
}

/** Whether AI features that need `purpose` can run now (M06 §7). Updates live via SSE. */
export function useAiStatus(purpose: AiPurpose): AiStatusGetResult {
  const query = useQuery(aiStatusOptions())
  const status = query.data?.items.find((item) => item.purpose === purpose)
  return {
    available: status?.available ?? false,
    pending: query.isPending,
    status,
    block: aiBlock(status),
  }
}
