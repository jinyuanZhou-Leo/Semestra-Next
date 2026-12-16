import { agentSessionGetOptions } from '@semestra/api-client/react-query'
import type { AgentSessionDetail } from '@semestra/api-client'
import { type QueryClient, useQuery } from '@tanstack/react-query'
import { preloadMarkdown } from './components/Markdown'

/**
 * The conversation query for every component that shows it: they share one cache entry, and
 * streamed events are applied to it (`use-chat.ts`). In a file of its own, light enough for the
 * route's loader.
 */
export function sessionQueryOptions(sessionId: string | null) {
  return {
    ...agentSessionGetOptions({ path: { id: sessionId ?? '' } }),
    enabled: sessionId !== null,
  }
}

const sessionOf = (detail: AgentSessionDetail) => detail.session

/**
 * The conversation itself (its title, scope, model) for what is around it, such as a header: the
 * query's `.session` alone, so it renders again when that changes, not on every word of an answer
 * streaming into the same query. Also the query's state (`isPending`, `isError`).
 */
export function useSessionInfo(sessionId: string | null) {
  return useQuery({ ...sessionQueryOptions(sessionId), select: sessionOf })
}

/**
 * Starts what opening a conversation needs, its messages and the renderer of its answers, before
 * it renders: on the way to its page (the route's loader) and on pointing at it in a list of
 * conversations. Resolves with the messages; the renderer loads on.
 */
export function prepareSession(queryClient: QueryClient, sessionId: string) {
  void preloadMarkdown()
  return queryClient.ensureQueryData(sessionQueryOptions(sessionId))
}

const INTENT_MS = 50 // as the router's `defaultPreloadDelay`
/** The one conversation about to be prepared: one pointer and one focus point at one at a time. */
let intent: { sessionId: string; timer: ReturnType<typeof setTimeout> } | undefined

/**
 * Pointing at (or focusing) a conversation in a list: prepares it after a moment, so moving the
 * pointer across the list does not fetch every conversation it passes. Spread on the entry.
 *
 * Every list of conversations shares one pending intent: pointing at another replaces it, and
 * leaving (or blurring) an entry cancels only that entry's, so the keyboard leaving A does not
 * cancel the pointer resting on B. Tabbing through a list prepares each entry it rests on for
 * longer than the delay.
 */
export function prepareOnIntent(queryClient: QueryClient, sessionId: string) {
  const start = () => {
    clearTimeout(intent?.timer)
    const timer = setTimeout(() => {
      intent = undefined
      void prepareSession(queryClient, sessionId).catch(() => {})
    }, INTENT_MS)
    intent = { sessionId, timer }
  }
  const cancel = () => {
    if (intent?.sessionId !== sessionId) return
    clearTimeout(intent.timer)
    intent = undefined
  }
  return { onPointerEnter: start, onFocus: start, onPointerLeave: cancel, onBlur: cancel }
}
