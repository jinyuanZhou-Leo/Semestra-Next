import type { Program } from '@semestra/api-client'
import type { QueryClient } from '@tanstack/react-query'
import { readUiPref, updateUiPref, useUiPref } from '@/app/ui-pref'
import type { ProgramDraft } from '../program-draft'

// How far the first run is, in the account's UI state (M02 §5.7): closing the tab, or going on in
// another browser, carries on where it was. Kept apart from the onboarding screen, so the routes'
// guards do not pull it into the first load.

/**
 * The Program the first run created, until onboarding is finished; null or unset otherwise, which
 * is how accounts that finished it (or are older than this) are told apart. In a key of its own:
 * two tabs each write where they are, and neither may lose which Program is the first one.
 */
export const FIRST_PROGRAM_KEY = 'onboarding.program_id'

/**
 * What `FIRST_PROGRAM_KEY` holds from just before the Program is created until its id is stored:
 * should the answer or the id get lost, the Program is still known as the first run's.
 */
export const CREATING = 'creating'

const PROGRESS_KEY = 'onboarding.progress'

/**
 * Where the first run is and what was typed. Steps are named by id, so a step that is offered on
 * one load and not the next cannot shift the others; `order` finds the one after it then. What the steps made (the Program, the term,
 * connections) is read from the server, not repeated here; an API key is never kept.
 */
export type Progress = {
  step: string
  order?: number
  /** What was typed as the user's name. */
  name?: string
  /** The Program form as typed. */
  program?: ProgramDraft
  /** What the Program form's setup rows were set to when it was last saved. */
  appliedSetup?: Record<string, unknown>
}

const START: Progress = { step: 'welcome' }

/** The progress, and a setter for some of its fields. */
export function useProgress(): [Progress, (change: Partial<Progress>) => void] {
  const [progress, setProgress] = useUiPref<Progress | null>(PROGRESS_KEY, null)
  return [
    progress ?? START,
    (change) => setProgress((current) => ({ ...START, ...current, ...change })),
  ]
}

/** Loads the progress, so that the screen opens on its step; unreadable, it starts over. */
export async function loadProgress(queryClient: QueryClient): Promise<void> {
  await readUiPref(queryClient, PROGRESS_KEY).catch(() => undefined)
}

/** The first run is over: nothing is left to carry on with. */
export function useClearProgress(): () => void {
  const [, setProgress] = useUiPref<Progress | null>(PROGRESS_KEY, null)
  const [, setProgram] = useUiPref<string | null>(FIRST_PROGRAM_KEY, null)
  return () => {
    setProgram(null)
    setProgress(null)
  }
}

/** Drops what a first run that ended another way (a restored backup) left behind. */
export function dropProgress(queryClient: QueryClient): Promise<void> {
  return updateUiPref<Progress | null>(queryClient, PROGRESS_KEY, (current) =>
    current ? null : undefined,
  )
}

/**
 * Where the first run stands. `unknown`: the account has Programs, and whether they are a first
 * run's could not be read; that is never taken for finished.
 */
export type FirstRun =
  | { state: 'under-way'; program: Program | undefined }
  | { state: 'finished' }
  | { state: 'unknown' }

/** The one rule for it, from the account's Programs and the stored `FIRST_PROGRAM_KEY`. */
export function firstRunOf(
  programs: readonly Program[],
  stored: string | null | undefined,
): Exclude<FirstRun, { state: 'unknown' }> {
  if (programs.length === 0) return { state: 'under-way', program: undefined }
  const program =
    // The account had none when this was stored, so the one it has now is the one being created.
    stored === CREATING ? programs[0] : programs.find((candidate) => candidate.id === stored)
  return program ? { state: 'under-way', program } : { state: 'finished' }
}

/**
 * Where the first run stands, for the routes. `/` goes by what this browser remembers
 * (`displayOnly`, see `readUiPref`), `/onboarding` by the server; when that can't be read, a
 * remembered run goes on, so the two never send the user back and forth.
 */
export async function readFirstRun(
  queryClient: QueryClient,
  programs: readonly Program[],
  { displayOnly = false }: { displayOnly?: boolean } = {},
): Promise<FirstRun> {
  if (programs.length === 0) return firstRunOf(programs, null)
  const read = async (remembered: boolean) =>
    firstRunOf(
      programs,
      await readUiPref<string | null>(queryClient, FIRST_PROGRAM_KEY, { displayOnly: remembered }),
    )
  try {
    return await read(displayOnly)
  } catch {
    const remembered = await read(true).catch(() => undefined)
    return remembered?.state === 'under-way' ? remembered : { state: 'unknown' }
  }
}
