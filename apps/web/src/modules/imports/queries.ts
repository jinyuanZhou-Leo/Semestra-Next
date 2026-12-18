import {
  type ImportSession,
  type ImportSessionDetail,
  type ImportsItemUpdateData,
  type ImportsSessionCommitResponse,
  importsItemUpdate,
  importsSessionCommit,
  importsSessionDiscard,
} from '@semestra/api-client'
import {
  importsSessionGetOptions,
  importsSessionGetQueryKey,
  importsSessionListOptions,
} from '@semestra/api-client/react-query'
import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { invalidateOperations } from '@/app/api'
import { toastError } from '@/lib/errors'
import { isReading } from './status'

/** Polls while the session is being read (the job's SSE progress also refetches it). */
export function useImportSession(sessionId: string | null) {
  return useQuery({
    ...importsSessionGetOptions({ path: { session_id: sessionId ?? '' } }),
    enabled: Boolean(sessionId),
    refetchInterval: (query) => (isReading(query.state.data) ? 2000 : false),
  })
}

export function useImportHistory(programId: string) {
  return useQuery(importsSessionListOptions({ path: { program_id: programId } }))
}

/** Every write returns the whole session; keep the cache in step without refetching. */
export function storeSession(queryClient: QueryClient, session: ImportSessionDetail) {
  queryClient.setQueryData(importsSessionGetQueryKey({ path: { session_id: session.id } }), session)
}

/** Field edits still being saved; a commit waits for them so it writes what the review shows. */
const pendingEdits = new Set<Promise<unknown>>()

export function trackEdit(edit: Promise<unknown>) {
  pendingEdits.add(edit)
  void edit.finally(() => pendingEdits.delete(edit))
}

export async function settleEdits() {
  await Promise.allSettled([...pendingEdits])
}

/** Saves of one session, one after another: a slow answer can never overwrite a later edit. */
const queues = new Map<string, Promise<unknown>>()

function queued<T>(sessionId: string, run: () => Promise<T>): Promise<T> {
  const next = (queues.get(sessionId) ?? Promise.resolve()).then(run, run)
  const done = () => {
    if (queues.get(sessionId) === next) queues.delete(sessionId)
  }
  queues.set(sessionId, next)
  next.then(done, done)
  return next
}

/**
 * The answer to an edit carries the session and only the items it touched (the edited one and
 * those whose decision or issues changed); the others stay as they are in the cache.
 */
function storeTouched(queryClient: QueryClient, session: ImportSessionDetail) {
  const touched = new Map(session.items.map((item) => [item.id, item]))
  queryClient.setQueryData<ImportSessionDetail>(
    importsSessionGetQueryKey({ path: { session_id: session.id } }),
    (current) =>
      current
        ? { ...session, items: current.items.map((item) => touched.get(item.id) ?? item) }
        : undefined,
  )
}

type ItemEdit = Pick<ImportsItemUpdateData, 'path'> & {
  body: Omit<ImportsItemUpdateData['body'], 'only_touched'>
}

/** `imports.item.update` for the review: queued per session and merged into the cached one. */
export function useItemUpdate({ onError }: { onError?: (error: unknown) => void } = {}) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ path, body }: ItemEdit) =>
      queued(path.session_id, async () => {
        const { data } = await importsItemUpdate({
          path,
          body: { ...body, only_touched: true },
          throwOnError: true,
        })
        return data
      }),
    onError,
    onSuccess: (session) => storeTouched(queryClient, session),
  })
}

type CommitResult = ImportsSessionCommitResponse

/**
 * Committing and discarding an import from its review, wherever it is reviewed (the dialog, a
 * course's "Read from a file", text pasted into the to-do list): a commit waits for the edits still
 * being saved, so it writes what the review shows, and runs once however often it is clicked.
 * Errors are shown as a toast; `commit` and `discard` then answer null and false.
 */
export function useSessionActions(sessionId: string) {
  const queryClient = useQueryClient()
  // Set before the pending edits are awaited, so a second click cannot start a second commit.
  const [committing, setCommitting] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  const commit = async ({
    itemIds,
    onCommitted,
  }: {
    /** Only these items (those that failed before); all that are ticked when absent. */
    itemIds?: string[]
    /** Before the review shows the committed session (e.g. to bring in what it wrote first). */
    onCommitted?: (result: CommitResult) => Promise<void> | void
  } = {}): Promise<CommitResult | null> => {
    if (committing) return null
    setCommitting(true)
    await settleEdits()
    const result = await importsSessionCommit({
      path: { session_id: sessionId },
      body: itemIds ? { item_ids: itemIds } : {},
      throwOnError: true,
    }).then(
      ({ data }) => data,
      (error: unknown) => {
        toastError(error)
        return null
      },
    )
    if (result) {
      await onCommitted?.(result)
      storeSession(queryClient, result.session)
      void invalidateOperations(queryClient, ['importsSessionList'])
    }
    setCommitting(false)
    return result
  }
  const discard = async (): Promise<boolean> => {
    setDiscarding(true)
    const done = await importsSessionDiscard({
      path: { session_id: sessionId },
      throwOnError: true,
    }).then(
      ({ data }) => {
        // Off the lists of unfinished imports at once (the status line, the menus' "Reading").
        queryClient.setQueriesData<{ items: ImportSession[] }>(
          { queryKey: [{ _id: 'importsSessionList', query: { unfinished: true } }] },
          (list) =>
            list?.items.some((s) => s.id === data.id)
              ? { ...list, items: list.items.filter((s) => s.id !== data.id) }
              : undefined,
        )
        return true
      },
      (error: unknown) => {
        toastError(error)
        return false
      },
    )
    invalidateOperations(queryClient, ['importsSessionGet', 'importsSessionList'])
    setDiscarding(false)
    return done
  }
  return { commit, committing, discard, discarding }
}
