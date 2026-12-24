import type { Program } from '@semestra/api-client'
import type { QueryClient } from '@tanstack/react-query'
import { readUiPref, useUiPref } from '@/app/ui-pref'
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

const PROGRESS_KEY = 'onboarding.progress'

/**
 * Where the first run is and what was typed. Steps are named by id, so a step that is offered on
 * one load and not the next cannot shift the others. What the steps made (the Program, the term,
 * connections) is read from the server, not repeated here; an API key is never kept.
 */
export type Progress = {
  step: string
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

/**
 * The Program of a first run that is not finished, among the account's Programs: `/` goes back to
 * onboarding for it. `displayOnly`: what this browser remembers is enough (see `readUiPref`).
 */
export async function unfinishedProgram(
  queryClient: QueryClient,
  programs: readonly Program[],
  options: { displayOnly?: boolean } = {},
): Promise<Program | undefined> {
  if (programs.length === 0) return undefined
  const id = await readUiPref<string | null>(queryClient, FIRST_PROGRAM_KEY, options).catch(
    () => null,
  )
  return programs.find((program) => program.id === id)
}
