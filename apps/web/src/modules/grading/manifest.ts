import { changedFields } from '@/app/changed-fields'
import { CalendarClock, ChartLine, GraduationCap, NotebookPen, Percent, Sigma } from 'lucide-react'
import { defineModule, preloadable } from '@/app/extensions'
import {
  COURSE_COLUMNS,
  MOBILE_COURSE_SECTIONS,
  MOBILE_OVERVIEW_SECTIONS,
  type MobileCourseSection,
  type MobileOverviewSection,
  PROGRAM_SETUP_FIELDS,
  type ProgramSetupField,
} from '@/modules/academics/types'
import { m } from '@/paraglide/messages'
import { TASK_DETAIL_SECTIONS, type TaskDetailSection } from '@/modules/tasks/types'
import { courseColumns } from './extensions/columns'
import {
  prefetchCourseSummary,
  prefetchGradesPage,
  prefetchProgramGrades,
  prefetchTermSummary,
  prefetchUpcoming,
  settingsPrefetch,
} from './queries'
import { applyScalePreset } from './extensions/scale-preset'

/** Queries that show grades; any change to grades or to the courses behind them refetches them. */
const GRADING_QUERIES = [
  'gradingGradebookGet',
  'gradingAssessmentList',
  'gradingAssessmentUpcoming',
  'gradingScaleGet',
  'gradingSummaryTerm',
  'gradingSummaryProgram',
  'gradingCourseSummaryList',
] as const

const GRADING_EVENTS = [
  'grading.assessment.created',
  'grading.assessment.updated',
  'grading.assessment.deleted',
  'grading.course_result.updated',
  'grading.scale.updated',
  // What a grade is counted against changes with the structure of the Program.
  'academics.program.updated',
  'academics.term.deleted',
  'academics.course.created',
  'academics.course.updated',
  'academics.course.deleted',
  'academics.course.terms_changed',
] as const

const settings = () => import('./settings/sections')
/** The rows settings search finds in the sections, loaded when the search box is focused. */
const searchRows = () => import('./settings/search')

const setupField: ProgramSetupField = {
  id: 'grading_scale_preset',
  order: 10,
  component: preloadable(() => import('./extensions/SetupField')),
  Summary: preloadable(() => import('./extensions/SetupSummary')),
  apply: applyScalePreset,
}

/**
 * M03 成绩与 GPA: the gradebook of every course, term and Program GPA, plan mode. Extension
 * points other modules can use are in `./types.ts`.
 */
export default defineModule({
  id: 'grading',
  kind: 'core',
  name: m.grading_name,
  description: m.grading_description,
  icon: Percent,
  pages: [
    {
      id: 'grades',
      scopes: ['course', 'term'],
      title: m.grading_nav_grades,
      icon: NotebookPen,
      // The two scopes' pages share little code: a term's page does not download the gradebook.
      component: {
        course: preloadable(() => import('./pages/CourseGradesPage')),
        term: preloadable(() => import('./pages/TermGradesPage')),
      },
      prefetch: prefetchGradesPage,
      mobile: { component: preloadable(() => import('./mobile/CourseGradesMobile')) },
      order: 20,
    },
  ],
  searchProviders: [
    {
      id: 'grading.assessments',
      title: m.grading_search_title,
      icon: NotebookPen,
      order: 20,
      search: (query, scope, queryClient) =>
        import('./search').then((search) => search.searchAssessments(query, scope, queryClient)),
    },
  ],
  cards: [
    {
      id: 'grading.courseSummary',
      scopes: ['course'],
      title: m.grading_card_course_summary,
      description: m.grading_card_course_summary_description,
      icon: GraduationCap,
      sizes: ['s', 'm'],
      defaultSize: 'm',
      component: preloadable(() => import('./cards/CourseSummaryCard')),
      prefetch: prefetchCourseSummary,
      multiple: false,
    },
    {
      id: 'grading.termSummary',
      scopes: ['term'],
      title: m.grading_card_term_summary,
      description: m.grading_card_term_summary_description,
      icon: Sigma,
      sizes: ['s', 'm'],
      defaultSize: 'm',
      component: preloadable(() => import('./cards/TermSummaryCard')),
      prefetch: prefetchTermSummary,
      multiple: false,
    },
    {
      id: 'grading.programKpis',
      scopes: ['program'],
      title: m.grading_card_program_kpis,
      description: m.grading_card_program_kpis_description,
      icon: Sigma,
      sizes: ['xl'],
      defaultSize: 'xl',
      component: preloadable(() => import('./cards/ProgramKpisCard')),
      prefetch: prefetchProgramGrades,
      multiple: false,
    },
    {
      id: 'grading.programCharts',
      scopes: ['program'],
      title: m.grading_card_program_charts,
      description: m.grading_card_program_charts_description,
      icon: ChartLine,
      sizes: ['l', 'xl'],
      defaultSize: 'l',
      component: preloadable(() => import('./cards/ProgramChartsCard')),
      prefetch: prefetchProgramGrades,
      multiple: false,
    },
    {
      id: 'grading.upcoming',
      scopes: ['term', 'course'],
      title: m.grading_card_upcoming,
      description: m.grading_card_upcoming_description,
      icon: CalendarClock,
      sizes: ['m', 'l'],
      defaultSize: 'm',
      component: preloadable(() => import('./cards/UpcomingCard')),
      prefetch: prefetchUpcoming,
      multiple: false,
    },
  ],
  settingsSections: [
    {
      id: 'program-grading',
      level: 'program',
      group: 'grades',
      title: m.grading_settings_program,
      description: m.grading_settings_program_description,
      icon: Percent,
      order: 30,
      component: preloadable(() => settings().then((s) => ({ default: s.ProgramGradingSection }))),
      search: () => searchRows().then((s) => s.programGrading),
      // The section also shows the `grading` namespace form (counting courses in progress).
      prefetch: (scope, queryClient) =>
        Promise.all([
          settingsPrefetch.program(scope, queryClient),
          import('@/app/settings/namespace-queries').then((forms) =>
            forms.prefetchNamespaceForm('grading', 'program', scope, queryClient),
          ),
        ]),
    },
    {
      id: 'course-grading',
      level: 'course',
      untitled: true,
      group: 'grades',
      title: m.grading_settings_course,
      icon: Percent,
      order: 30,
      component: preloadable(() => settings().then((s) => ({ default: s.CourseGradingSection }))),
      search: () => searchRows().then((s) => s.courseGrading),
      prefetch: settingsPrefetch.course,
    },
  ],
  extensions: {
    [COURSE_COLUMNS]: courseColumns,
    [MOBILE_COURSE_SECTIONS]: [
      {
        id: 'grading.summary',
        order: 10,
        component: preloadable(() => import('./mobile/GradeSummarySection')),
      },
    ] satisfies MobileCourseSection[],
    [MOBILE_OVERVIEW_SECTIONS]: [
      {
        id: 'grading.grade',
        order: 20,
        component: preloadable(() => import('./mobile/CourseGradeSection')),
      },
    ] satisfies MobileOverviewSection[],
    [PROGRAM_SETUP_FIELDS]: [setupField],
    [TASK_DETAIL_SECTIONS]: [
      {
        id: 'grading.assessment',
        Component: preloadable(() => import('./extensions/TaskGradebook')),
      },
    ] satisfies TaskDetailSection[],
  },
  uiPrefPrefixes: ['grading.'],
  // Gradebooks, a term's summary and the grading scale: shown at once when opened again, then read again (`app/kept-queries.ts`).
  keptQueries: {
    operations: ['gradingGradebookGet', 'gradingSummaryTerm', 'gradingScaleGet'],
  },
  realtimeInvalidations: {
    ...Object.fromEntries(GRADING_EVENTS.map((event) => [event, GRADING_QUERIES])),
    // A term's dates order a course's terms (where a year course's grade counts) and say which
    // courses are finished; its name shows in the Program's GPA by term, its breaks in no grade.
    'academics.term.updated': [
      (data) => {
        const has = changedFields(data)
        if (has('start_date', 'end_date')) return GRADING_QUERIES
        return has('name') ? ['gradingSummaryProgram'] : []
      },
    ],
    // Whether unfinished courses count in term grades is a Program setting.
    'settings.values.updated': [
      (data) => (data.namespace === 'grading' ? ['gradingSummaryTerm'] : []),
    ],
  },
})
