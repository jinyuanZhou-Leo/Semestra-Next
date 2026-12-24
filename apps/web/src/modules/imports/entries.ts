import {
  type ImportSession,
  importsSessionCommit,
  importsSessionDiscard,
  importsSessionGet,
  importsSessionList,
} from '@semestra/api-client'
import { toast } from 'sonner'
import type { QueryClient } from '@tanstack/react-query'
import type { FileDropContribution, Scope } from '@/app/extensions'
import type {
  CourseDraft,
  CreatedCourseMapping,
  TermWizardContext,
  TermWizardImportSource,
} from '@/modules/academics/types'
import type { AssessmentImportSource } from '@/modules/grading/types'
import type { MeetingImportSource } from '@/modules/schedule/types'
import { m } from '@/paraglide/messages'
import { importDetail } from './entry-detail'
import { openImport } from './launcher'
import { pickerOf, SOURCES } from './sources'
import type { ImportItem, ImportRequest, ImportSourceKind } from './types'
import {
  forNewTerm,
  type ImportKey,
  isUnfinished,
  matchesKey,
  unfinishedImportsOptions,
  wizardTarget,
} from './unfinished'

/**
 * The import sources M08 contributes to other modules' extension points (M08 §6.1). Each one
 * opens the import dialog through `openImport` and resolves when the user closes it.
 */

type Extras = { importSessionId: string; importItemId: string }

type CourseItem = Extract<ImportItem, { type: 'course' }>

/** A course the user kept in the review, as the wizard's draft. */
function courseDraft(session: ImportSession, item: CourseItem): CourseDraft {
  const { data } = item
  const extras: Extras = { importSessionId: session.id, importItemId: item.id }
  return {
    code: data.code ?? undefined,
    title: data.title,
    credits: data.credits ?? undefined,
    instructors: data.instructors,
    description: data.description ?? undefined,
    plannedTerms: data.planned_terms ?? undefined,
    // The course on the source when it says (an LMS course), so importing it again replaces it.
    source: { kind: session.source_kind, ref: data.source_ref ?? item.id },
    extras,
  }
}

const kept = (item: ImportItem): item is CourseItem =>
  item.type === 'course' && item.decision === 'accept'

export function wizardSource(source: ImportSourceKind): TermWizardImportSource {
  return wizardImportSource({
    key: (context) => ({ source, target: wizardTarget(context) }),
    id: `imports.${source}`,
    title: SOURCES[source].title,
    description: pickerOf(source).hint,
    Detail: importDetail(
      (context) => ({ source, target: wizardTarget(context) }),
      pickerOf(source).hint,
    ),
    icon: pickerOf(source).icon,
    requires: pickerOf(source).purpose ? `ai.${pickerOf(source).purpose}` : undefined,
    request: ({ programId, startDate, endDate, termId, opened }) => ({
      programId,
      source,
      target: { kind: 'term_wizard', start_date: startDate, end_date: endDate, term_id: termId },
      mode: 'wizard',
      ...opened,
    }),
  })
}

/**
 * A term wizard source backed by an import session (also M09's "Import courses from LMS"):
 * the reviewed courses become the wizard's drafts, and once the wizard created them the session
 * is committed with that mapping, writing everything that belongs to them.
 */
export function wizardImportSource({
  request,
  key,
  ...entry
}: Omit<TermWizardImportSource, 'launch' | 'onCoursesCreated' | 'onDraftDiscarded' | 'restore'> & {
  request: (ctx: TermWizardContext) => ImportRequest | null
  /** The imports this source starts for a term, to find the ones a discarded draft leaves. */
  key: (ctx: TermWizardContext) => ImportKey
}): TermWizardImportSource {
  return {
    ...entry,
    launch: async (ctx) => {
      const wanted = request(ctx)
      const outcome = wanted ? await openImport(wanted) : null
      if (!outcome) return []
      const { session } = outcome
      return session.items.filter(kept).map((item) => courseDraft(session, item))
    },
    // A kept draft stores only which item each row is; the rest is read back from its import,
    // which may be gone (cleared after a while, or not in a backup).
    restore: async (drafts) => {
      const ids = new Set(
        drafts.flatMap((d) => (d.extras ? [(d.extras as Extras).importSessionId] : [])),
      )
      const sessions = new Map(
        await Promise.all(
          [...ids].map(async (id) => {
            const { data, response } = await importsSessionGet({ path: { session_id: id } })
            if (!data && response?.status !== 404)
              throw new Error(`import ${id}: ${response?.status}`)
            return [id, data && isUnfinished(data) ? data : null] as const
          }),
        ),
      )
      return drafts.map((draft) => {
        const extras = draft.extras as Extras | undefined
        const session = extras && sessions.get(extras.importSessionId)
        const item = session?.items.find((i) => i.id === extras?.importItemId)
        return session && item && kept(item) ? courseDraft(session, item) : null
      })
    },
    // The wizard created the courses (and the term); now write what belongs to them.
    onCoursesCreated: async (mapping: CreatedCourseMapping) => {
      const bySession = new Map<string, { item_id: string; course_id: string }[]>()
      for (const { draft, courseId } of mapping) {
        const extras = draft.extras as Extras | undefined
        if (!extras) continue
        const list = bySession.get(extras.importSessionId) ?? []
        list.push({ item_id: extras.importItemId, course_id: courseId })
        bySession.set(extras.importSessionId, list)
      }
      let failed = 0
      for (const [sessionId, courses] of bySession) {
        const { data } = await importsSessionCommit({
          path: { session_id: sessionId },
          body: { wizard_courses: courses },
          throwOnError: true,
        })
        failed += data.failed
      }
      if (failed > 0) toast.error(m.imports_commit_partial({ failed }))
    },
    // The draft and its imports go together (M02 §5.6): every import started for a new term in
    // the Program (whatever dates it was for), as a Program has one draft. Imports its rows came
    // from that were cleared already are simply not there.
    onDraftDiscarded: async (ctx) => {
      const { data } = await importsSessionList({
        path: { program_id: ctx.programId },
        query: { unfinished: true, limit: 100 },
        throwOnError: true,
      })
      const leftover = data.items.filter((session) => forNewTerm(session, key(ctx)))
      await Promise.all(
        leftover.map((session) => importsSessionDiscard({ path: { session_id: session.id } })),
      )
    },
  }
}

/** The gradebook's "Import from… → Syllabus": commits in the dialog, so no drafts come back. */
export const syllabusGradingSource: AssessmentImportSource = {
  id: 'imports.syllabus',
  title: m.imports_source_syllabus_grading,
  description: m.imports_source_syllabus_grading_description,
  Detail: importDetail(
    ({ courseId }: { programId: string; courseId: string }) => ({
      source: 'syllabus',
      target: { kind: 'course', course_id: courseId },
    }),
    m.imports_source_syllabus_grading_description,
  ),
  emptyAction: m.imports_source_syllabus_grading_empty,
  icon: pickerOf('syllabus').icon,
  launch: async ({ programId, courseId }) => {
    await openImport({
      programId,
      source: 'syllabus',
      target: { kind: 'course', course_id: courseId },
      mode: 'direct',
    })
    return []
  },
}

export function meetingSource(source: 'ics' | 'timetable_image'): MeetingImportSource {
  return {
    id: `imports.${source}`,
    title: SOURCES[source].title,
    description: pickerOf(source).hint,
    Detail: importDetail(
      ({ courseId, termId }: { programId: string; courseId: string; termId: string }) => ({
        source,
        target: { kind: 'course', course_id: courseId, term_id: termId },
      }),
      pickerOf(source).hint,
    ),
    icon: pickerOf(source).icon,
    launch: async ({ programId, courseId, termId }) => {
      await openImport({
        programId,
        source,
        target: { kind: 'course', course_id: courseId, term_id: termId },
        mode: 'direct',
      })
    },
  }
}

/**
 * Files dropped on a course page open the import that page offers, with them picked (M08 §6.1):
 * a syllabus on the gradebook or the course overview, a calendar file or a timetable screenshot
 * on the course schedule. Reading starts when the user presses "Read", as from the menu. When
 * that import is already under way, the overlay says the drop opens it instead, and it does.
 */
export function courseFileDrop(
  source: 'syllabus' | 'ics' | 'timetable_image',
  pages: readonly string[],
  label: () => string,
): FileDropContribution {
  const key = (courseId: string): ImportKey => ({
    source,
    target: { kind: 'course', course_id: courseId },
  })
  const waiting = (scope: Scope, queryClient: QueryClient) =>
    scope.kind === 'course' &&
    (queryClient
      .getQueryData(unfinishedImportsOptions(scope.programId).queryKey)
      ?.items.some((session) => matchesKey(session, key(scope.courseId))) ??
      false)
  return {
    id: `imports.${source}`,
    pages,
    accept: pickerOf(source).accept ?? {},
    label: (scope, queryClient) =>
      waiting(scope, queryClient) ? m.imports_drop_resume() : label(),
    onDrop: (scope, files) => {
      if (scope.kind !== 'course') return
      void openImport({
        programId: scope.programId,
        source,
        target: { kind: 'course', course_id: scope.courseId },
        mode: 'direct',
        files,
      })
    },
  }
}
