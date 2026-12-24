import type {
  AssessmentPatchData,
  CoursePatchData,
  EventPatchData,
  ImportSessionDetail,
  SessionTarget,
  SourceOptions,
  TaskPatchData,
} from '@semestra/api-client'
import type { ComponentType } from 'react'
import type { ImportKey } from './unfinished'

/**
 * An item of an import (M08 §2): the server's schema, one per type, so checking `type` narrows
 * `data` to that type's draft (`modules/imports/schemas.py`). Dates are `YYYY-MM-DD`, times
 * `HH:MM:SS`; a field the draft has no value for is left out.
 */
export type ImportItem = ImportSessionDetail['items'][number]
export type ItemType = ImportItem['type']
/** The draft of one item type. */
export type ItemData<T extends ItemType> = Extract<ImportItem, { type: T }>['data']

/**
 * Any `*_patch`: an existing thing (a course, an assessment, or a to-do or event an earlier import
 * or an announcement changes) and its changed fields; `label` names it as it is now.
 */
export type PatchData = CoursePatchData | TaskPatchData | EventPatchData | AssessmentPatchData

export type ImportSourceKind = 'ics' | 'syllabus' | 'timetable_image' | 'text'

/**
 * The first step of the import dialog for a source that creates the session itself, e.g. M09's
 * LMS course and assignment pickers. `component` calls `onStarted` with the new session.
 */
type ImportPicker = {
  title: () => string
  /** Shown instead of `title` when it depends on loaded data (M09: "Import courses from Canvas"). */
  Title?: ComponentType
  hint: () => string
  component: ComponentType<{ onStarted: (session: ImportSessionDetail) => void }>
  /** The imports this picker starts: an unfinished one opens where it stands instead. */
  resumes?: ImportKey
  /**
   * What is picked is all there is to check (M09's courses: nothing was read by a model): in
   * `wizard` mode the dialog closes with the new session at once, and the wizard's own course
   * table is the one review (M00 §4.8).
   */
  final?: boolean
}

/**
 * What an import source asks the import dialog for. `wizard` stops after the review and hands
 * the courses to the term wizard (the rest is written once the term exists); `direct` commits
 * from the dialog.
 */
export type ImportRequest = {
  programId: string
  mode: 'wizard' | 'direct'
} & (
  | {
      source: ImportSourceKind
      target: SessionTarget
      /** Passed to `imports.session.create` (e.g. `{ only: 'course_info' }`). */
      sourceMeta?: SourceOptions
      /** Files already in hand (dropped on a page): the picker starts with them, not reading yet. */
      files?: File[]
      /** What they go into, said when they did not come from its page (opened with the app). */
      into?: string
    }
  | { source: 'picker'; picker: ImportPicker }
  /**
   * An import that already exists (one created elsewhere, e.g. M09's changed assignments, or
   * one the user comes back to): it opens where it stands. `title` defaults to its source's.
   */
  | { source: 'session'; sessionId: string; title?: () => string }
)

export type FileImportRequest = Extract<ImportRequest, { source: ImportSourceKind }>

/** null when the user closed the dialog without finishing. */
export type ImportOutcome = { session: ImportSessionDetail } | null
