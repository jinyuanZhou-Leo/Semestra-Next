import type { Board, BoardCard } from '@semestra/api-client'
import {
  layoutsBoardGetOptions,
  layoutsCardUpdateSettingsMutation,
} from '@semestra/api-client/react-query'
import {
  type QueryClient,
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { BoardKind, Scope } from '../extensions'
import { markUpToDate, requestIdOf, withRequestId } from '../own-requests'

export type BoardRef = { scope_type: BoardKind; scope_id: string }

/** The backend board of a scope; the Today board belongs to the Program (M04 §5.1). */
export function boardRef(scope: Scope, board?: 'scope' | 'today'): BoardRef {
  if (board === 'today') return { scope_type: 'today', scope_id: scope.programId }
  switch (scope.kind) {
    case 'program':
      return { scope_type: 'program', scope_id: scope.programId }
    case 'term':
      return { scope_type: 'term', scope_id: scope.termId }
    case 'course':
      return { scope_type: 'course', scope_id: scope.courseId }
  }
}

export function boardOptions(ref: BoardRef) {
  return layoutsBoardGetOptions({ path: ref })
}

export function useBoard(ref: BoardRef) {
  return useQuery(boardOptions(ref))
}

const BOARD_QUERIES = [{ _id: 'layoutsBoardGet' }]

/** Applies `patch` to the card `instanceId` in every cached board. */
function patchCachedCard(
  queryClient: QueryClient,
  instanceId: string,
  patch: (card: BoardCard) => BoardCard,
) {
  queryClient.setQueriesData<Board>({ queryKey: BOARD_QUERIES }, (board) =>
    board && board.cards.some((c) => c.instance_id === instanceId)
      ? {
          ...board,
          cards: board.cards.map((c) => (c.instance_id === instanceId ? patch(c) : c)),
        }
      : board,
  )
}

export type CardSettingsStatus = 'idle' | 'saving' | 'error'

/** Bytes of a request body below which it may be sent with `keepalive` (the browser's budget is 64 KB, shared). */
const KEEPALIVE_BODY_LIMIT = 60_000

/**
 * A card's settings, changed from inside the card (a counter's value, a note's text) or saved
 * whole from its settings dialog. `settings` is what the host gave the card (its `settings` prop).
 *
 * - `update(patch)` shows the change at once in `value` and saves it `delayMs` after the last
 *   change (0: at once), merged into the settings last received: the backend replaces the whole
 *   object. Changes still waiting are sent when the card unmounts or the page is hidden.
 * - `save(next)` saves the whole object now; it settles when the server has it and rejects if
 *   the save fails.
 *
 * Every save changes the board cache at once and is rolled back if it fails, unless a newer save
 * of the card is on its way; saves reach the server one at a time, in the order made, so the
 * newest values are what it ends with. Each save of `update` carries every change of this hook
 * whose save has not settled yet: a change whose delay runs out while an earlier save is still on
 * its way is sent with that save's changes too, so if the earlier save fails, the later one retries
 * them. Every failed save of this hook sets `status` to `error` (once no save of the card is on its
 * way) until a later save of this hook succeeds, and drops its own change from `value`; changes
 * made while it was on its way are kept. A failed change that only a save from elsewhere (the
 * settings dialog) follows may be lost, and that save succeeding does not clear this hook's
 * `error`. `value` keeps showing a change until its save has
 * settled (a refetch in between does not take it back). `hasUnsaved()` says, when it is called
 * (not as of the last render), whether changes are not saved yet. `status` is `saving` while any
 * save of the card is waiting or running, from this hook or another one of the same card (its
 * settings dialog), so every hook of a card agrees.
 */
export function useCardSettings<T extends object>(
  instanceId: string,
  settings: T,
  { delayMs = 0 }: { delayMs?: number } = {},
) {
  const queryClient = useQueryClient()
  // The last failed save, until a later one succeeds (this hook's own).
  const [failed, setFailed] = useState<{ error: unknown } | null>(null)
  // What `value` shows over `settings`: the changes not settled yet, in the order made.
  const [unsettled, setUnsettled] = useState<Partial<T> | null>(null)
  /** Changes whose save has started and not settled, oldest first. */
  const sent = useRef<Partial<T>[]>([])
  /** Changes waiting for the delay to run out. */
  const waiting = useRef<Partial<T> | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const received = useRef(settings)
  useEffect(() => {
    received.current = settings
  })
  // One scope per card: TanStack Query runs its saves one after another, in the order made.
  const mutationKey = ['layouts.card_settings', instanceId]
  // `mutateAsync` is stable, so `update` and `save` change only with the card and the delay.
  const { mutateAsync } = useMutation({
    ...withRequestId(layoutsCardUpdateSettingsMutation()),
    mutationKey,
    scope: { id: `layouts.card_settings.${instanceId}` },
  })
  // Every hook of the card (the card, its settings dialog) sees the same saves.
  const saving = useIsMutating({ mutationKey }) > 0
  // Whether no newer save of this card is still waiting or running.
  const isLatest = () => queryClient.isMutating({ mutationKey }) === 0

  async function save(next: T, unloading = false): Promise<void> {
    let previous: Record<string, unknown> | undefined
    patchCachedCard(queryClient, instanceId, (card) => {
      previous = card.settings
      return { ...card, settings: { ...next } as Record<string, unknown> }
    })
    try {
      const variables = {
        path: { instance_id: instanceId },
        body: { settings: next as Record<string, never> },
        // The page is going away: the browser lets a keepalive request finish after it. All
        // keepalive requests of the page share one 64 KB budget, and the browser refuses the
        // request outright over it, so a big body goes as an ordinary request.
        ...(unloading && JSON.stringify(next).length < KEEPALIVE_BODY_LIMIT
          ? { keepalive: true }
          : {}),
      }
      await mutateAsync(variables)
      // The boards already show what this save wrote: its own event fetches nothing.
      markUpToDate(queryClient, requestIdOf(variables), { queryKey: BOARD_QUERIES })
      setFailed(null)
    } catch (err) {
      // Every failure is reported until a later save succeeds; only the newest save rolls back,
      // so an older failure does not undo a newer value.
      setFailed({ error: err })
      if (isLatest()) {
        if (previous) {
          const restore = previous
          patchCachedCard(queryClient, instanceId, (card) => ({ ...card, settings: restore }))
        }
        void queryClient.invalidateQueries({ queryKey: BOARD_QUERIES })
      }
      throw err
    }
  }

  const showUnsettled = () => {
    const changes = [...sent.current, ...(waiting.current ? [waiting.current] : [])]
    setUnsettled(changes.length > 0 ? Object.assign({}, ...changes) : null)
  }

  /** Sends the waiting changes now, if any. */
  const flush = (unloading = false) => {
    clearTimeout(timer.current)
    timer.current = undefined
    const patch = waiting.current
    if (!patch) return
    waiting.current = null
    sent.current.push(patch)
    const next = { ...received.current, ...Object.assign({}, ...sent.current) } as T
    // `save` reports the failure; a later save of this hook carries this change again.
    void save(next, unloading)
      .catch(() => undefined)
      .then(() => {
        // Settled: on success the cache has the values; on failure only this change goes.
        sent.current = sent.current.filter((p) => p !== patch)
        showUnsettled()
      })
  }

  const update = (patch: Partial<T>) => {
    waiting.current = { ...waiting.current, ...patch }
    showUnsettled()
    clearTimeout(timer.current)
    if (delayMs > 0) timer.current = setTimeout(() => flush(), delayMs)
    else flush()
  }

  // Waiting changes are not lost when the card goes away or the tab is closed.
  const leave = useEffectEvent((unloading = false) => flush(unloading))
  useEffect(() => {
    const onHide = () => leave(true)
    addEventListener('pagehide', onHide)
    return () => {
      removeEventListener('pagehide', onHide)
      leave()
    }
  }, [])

  const hasUnsaved = () => waiting.current !== null || sent.current.length > 0

  return {
    value: { ...settings, ...unsettled } as T,
    update,
    save,
    hasUnsaved,
    status: (saving ? 'saving' : failed ? 'error' : 'idle') as CardSettingsStatus,
    error: failed?.error ?? null,
  }
}
