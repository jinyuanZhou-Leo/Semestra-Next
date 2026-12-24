import type { ImportSessionDetail } from '@semestra/api-client'
import { lmsProgramBindingGetOptions } from '@semestra/api-client/react-query'
import { ClipboardList, School, ScrollText } from 'lucide-react'
import { Suspense, useEffect } from 'react'
import { preload, preloadable } from '@/app/extensions'
import type { TermWizardImportSource } from '@/modules/academics/types'
import type { AssessmentImportSource } from '@/modules/grading/types'
import { wizardImportSource } from '@/modules/imports/entries'
import { importDetail } from '@/modules/imports/entry-detail'
import { openImport } from '@/modules/imports/launcher'
import { wizardTarget } from '@/modules/imports/unfinished'
import { m } from '@/paraglide/messages'
import { useProgramProviderName } from '../providers'
import type { CourseImportTarget } from './CoursePicker'
import { syllabusImportKey } from './keys'

type Started = { onStarted: (session: ImportSessionDetail) => void }

// The pickers load when an import starts, not with the app (this file is part of the manifest).
const CoursePicker = preloadable<Started & { programId: string; target: CourseImportTarget }>(() =>
  import('./CoursePicker').then((mod) => ({ default: mod.CoursePicker })),
)
const AssignmentPicker = preloadable<Started & { courseId: string }>(() =>
  import('./AssignmentPicker').then((mod) => ({ default: mod.AssignmentPicker })),
)
const SyllabusPicker = preloadable<Started & { courseId: string }>(() =>
  import('./SyllabusPicker').then((mod) => ({ default: mod.SyllabusPicker })),
)

/** "Import courses from {provider}": the Program's platform, "LMS" while unbound or loading. */
function CoursesTitle({ programId }: { programId: string }) {
  const provider = useProgramProviderName(programId)
  // Shown before the user picks this source, so the picker is there when the dialog opens.
  useEffect(() => void preload(CoursePicker), [])
  return provider ? m.lms_import_courses_from({ provider }) : m.lms_import_courses()
}

/** "{provider} assignments" for a course's gradebook menu, from the Program's platform. */
function AssignmentsTitle({ programId }: { programId: string }) {
  const provider = useProgramProviderName(programId)
  useEffect(() => void preload(AssignmentPicker), [])
  return provider ? m.lms_import_assignments_from({ provider }) : m.lms_import_assignments()
}

/** "{provider} syllabus" for a course's gradebook menu, from the Program's platform. */
function SyllabusTitle({ programId }: { programId: string }) {
  const provider = useProgramProviderName(programId)
  useEffect(() => void preload(SyllabusPicker), [])
  return provider ? m.lms_import_syllabus_from({ provider }) : m.lms_import_syllabus()
}

/** The M08 import dialog, starting with the course picker (M09 §7.2). */
function courseRequest(programId: string, target: CourseImportTarget) {
  void preload(CoursePicker)
  return {
    programId,
    mode: 'wizard' as const,
    source: 'picker' as const,
    picker: {
      title: m.lms_import_courses,
      Title: () => <CoursesTitle programId={programId} />,
      hint: m.lms_import_courses_hint,
      component: ({ onStarted }: Started) => (
        <Suspense fallback={null}>
          <CoursePicker programId={programId} target={target} onStarted={onStarted} />
        </Suspense>
      ),
      // Picking is the whole import: the courses go straight to the term's course table.
      final: true,
    },
  }
}

/** "Import courses from {provider}" in the term wizard and "Add course": courses first, then the links. */
export const wizardCourseSource: TermWizardImportSource = wizardImportSource({
  id: 'lms.courses',
  title: m.lms_import_courses,
  Title: CoursesTitle,
  query: (programId) => lmsProgramBindingGetOptions({ path: { program_id: programId } }),
  description: m.lms_import_courses_hint,
  icon: School,
  requires: 'lms',
  // Loaded when a first term is being made: this file is part of the manifest.
  termDates: (program, queryClient) =>
    import('./term-dates').then((dates) => dates.termDates(program, queryClient)),
  order: 0,
  key: ({ startDate, endDate }) => ({
    source: 'lms',
    target: wizardTarget({ startDate, endDate }),
    lms: 'courses',
  }),
  request: ({ programId, startDate, endDate }) => courseRequest(programId, { startDate, endDate }),
})

/** The gradebook's "Import from… → {provider} assignments": committed in the dialog. */
export const assignmentSource: AssessmentImportSource = {
  id: 'lms.assignments',
  title: m.lms_import_assignments,
  Title: AssignmentsTitle,
  query: ({ programId }) => lmsProgramBindingGetOptions({ path: { program_id: programId } }),
  icon: ClipboardList,
  description: m.lms_import_assignments_hint,
  Detail: importDetail(
    ({ courseId }: { programId: string; courseId: string }) => ({
      source: 'lms',
      target: { kind: 'course', course_id: courseId },
      lms: 'assignments',
    }),
    m.lms_import_assignments_hint,
  ),
  launch: async ({ programId, courseId }) => {
    void preload(AssignmentPicker)
    await openImport({
      programId,
      mode: 'direct',
      source: 'picker',
      picker: {
        title: m.lms_import_assignments,
        Title: () => <AssignmentsTitle programId={programId} />,
        hint: m.lms_import_assignments_hint,
        component: ({ onStarted }) => (
          <Suspense fallback={null}>
            <AssignmentPicker courseId={courseId} onStarted={onStarted} />
          </Suspense>
        ),
        resumes: {
          source: 'lms',
          target: { kind: 'course', course_id: courseId },
          lms: 'assignments',
        },
      },
    })
    return []
  },
}

/**
 * The gradebook's "Import from… → {provider} syllabus": the grading scheme and dates read from
 * the course's syllabus on the platform, reviewed in the dialog. The Canvas tab's "Read syllabus"
 * next to the syllabus starts the same import (`SyllabusImportButton`).
 */
export const syllabusSource: AssessmentImportSource = {
  id: 'lms.syllabus',
  title: m.lms_import_syllabus,
  Title: SyllabusTitle,
  query: ({ programId }) => lmsProgramBindingGetOptions({ path: { program_id: programId } }),
  icon: ScrollText,
  description: m.lms_import_syllabus_hint,
  Detail: importDetail(
    ({ courseId }: { programId: string; courseId: string }) => syllabusImportKey(courseId),
    m.lms_import_syllabus_hint,
  ),
  launch: async ({ programId, courseId }) => {
    void preload(SyllabusPicker)
    await openImport({
      programId,
      mode: 'direct',
      source: 'picker',
      picker: {
        title: m.lms_import_syllabus,
        Title: () => <SyllabusTitle programId={programId} />,
        hint: m.lms_import_syllabus_hint,
        component: ({ onStarted }) => (
          <Suspense fallback={null}>
            <SyllabusPicker courseId={courseId} onStarted={onStarted} />
          </Suspense>
        ),
        resumes: syllabusImportKey(courseId),
      },
    })
    return []
  },
}
