import { type ImportSessionDetail, importsSessionCreate } from '@semestra/api-client'
import type { QueryClient } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import { invalidateOperations } from '@/app/api'
import type { PastedScope, PastedTarget } from './pasted'
import { storeSession } from './queries'

// Sending pasted text: kept apart from `pasted.ts`, which the app-wide import overlay reads at
// sign-in, so the session cache and the request stay with the to-do list that starts one.

/**
 * A text being sent, until its import exists: shown in its place right away, so the new to-do
 * turns into the reading without a gap. `origin` is the board card it was pasted in.
 */
export type StartingPaste = { key: number; target: PastedTarget; text: string; origin?: string }

let starting: readonly StartingPaste[] = []
let nextKey = 1
const listeners = new Set<() => void>()
function emit() {
  for (const listener of listeners) listener()
}

export function useStartingPastes(): readonly StartingPaste[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => starting,
  )
}

/**
 * Starts reading pasted text for its dates (the click is the user's choice to read it): the import
 * exists, and is in the list of unfinished ones, once this resolves. A board card it was pasted
 * in (`origin`) is kept with the import, so it is reviewed in that card wherever it is opened.
 */
export async function startPastedImport(
  queryClient: QueryClient,
  programId: string,
  target: PastedTarget,
  text: string,
  origin?: string,
): Promise<ImportSessionDetail> {
  const entry = { key: nextKey++, target, text, origin }
  starting = [...starting, entry]
  emit()
  try {
    const { data } = await importsSessionCreate({
      path: { program_id: programId },
      body: {
        source_kind: 'paste',
        target: target.courseId
          ? { kind: 'course', course_id: target.courseId }
          : { kind: 'term', term_id: target.termId ?? null },
        text,
        source_meta: {
          pasted: {
            ...(origin ? { card_id: origin } : {}),
            ...(target.listId ? { list_id: target.listId } : {}),
            ...(target.page ? { page: target.page } : {}),
          },
        },
      },
      throwOnError: true,
    })
    storeSession(queryClient, data)
    await invalidateOperations(queryClient, ['importsSessionList'])
    return data
  } finally {
    starting = starting.filter((each) => each !== entry)
    emit()
  }
}

export function startingInScope({ target }: StartingPaste, scope: PastedScope): boolean {
  if (scope.courseId) return target.courseId === scope.courseId
  if (scope.termId) return target.termId === scope.termId
  return true
}
