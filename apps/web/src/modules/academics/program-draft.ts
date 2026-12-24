import type { Program } from '@semestra/api-client'
import { detectTimezone } from './components/TimezoneSelect'

/** The Program form as typed. */
export type ProgramDraft = {
  name: string
  institution: string
  timezone: string
  credits: string
  /** The rows other modules add (`academics.programSetupFields`), by id. */
  setup: Record<string, unknown>
}

export const emptyProgram = (): ProgramDraft => ({
  name: '',
  institution: '',
  timezone: detectTimezone(),
  credits: '0.5',
  setup: {},
})

/** The form for a Program that exists; `setup` is not part of it. */
export const programDraftOf = (
  program: Program,
  setup: Record<string, unknown> = {},
): ProgramDraft => ({
  name: program.name,
  institution: program.institution ?? '',
  timezone: program.timezone,
  credits: String(program.default_course_credits),
  setup,
})
