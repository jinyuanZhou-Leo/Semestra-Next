import {
  BookOpen,
  CalendarRange,
  ChartColumn,
  GraduationCap,
  Info,
  LayoutDashboard,
  ListChecks,
  Palette,
  Trash2,
} from 'lucide-react'
import type { CalendarInfo, TermList } from '@semestra/api-client'
import { defineModule, preloadable } from '@/app/extensions'
import TermsActions from './cards/TermsActions'
import { m } from '@/paraglide/messages'
import { termsOn, weeksOn } from './by-date'
import { addCourseCommand, academicsNavigation, newTermCommand } from './commands'
import { AddCourseHost } from './components/AddCourseHost'
import { NewTermHost } from './components/NewTermHost'
import { TermDayWatcher } from './TermDayWatcher'
import {
  prefetchCourseInfo,
  prefetchTermCourses,
  prefetchTerms,
  settingsPrefetch,
  termChangeTargets,
} from './queries'

/** Every query this module shows; any academics change refetches them (they are small). */
const ACADEMICS_QUERIES = [
  'academicsProgramList',
  'academicsProgramGet',
  'academicsTermList',
  'academicsTermGet',
  'academicsTermGetWeeks',
  'academicsTermPreviewDelete',
  'academicsCourseList',
  'academicsCourseGet',
] as const

const EVENTS = [
  'academics.program.created',
  'academics.program.updated',
  'academics.program.deleted',
  'academics.term.created',
  'academics.term.deleted',
  'academics.course.created',
  'academics.course.updated',
  'academics.course.deleted',
  'academics.course.terms_changed',
] as const

const settings = () => import('./settings/sections')
/** The rows settings search finds in the sections, loaded when the search box is focused. */
const searchRows = () => import('./settings/search')

/**
 * M02 学业结构与导航: Programs, terms and courses, the navigation shell around them, the term
 * wizard and onboarding. Extension points for other modules are in `./types.ts`.
 */
export default defineModule({
  id: 'academics',
  kind: 'core',
  name: m.academics_name,
  description: m.academics_description,
  icon: GraduationCap,
  pages: [
    {
      id: 'overview',
      scopes: ['term', 'course'],
      title: m.academics_nav_overview,
      icon: LayoutDashboard,
      mobile: { component: preloadable(() => import('./mobile/CourseOverviewMobile')) },
      board: 'scope',
      order: 0,
    },
    // The Program's board, at the bottom of the sidebar rather than among the term's pages.
    {
      id: 'summary',
      scopes: ['program'],
      title: m.academics_nav_summary,
      icon: ChartColumn,
      board: 'scope',
      order: 100,
    },
  ],
  // "Terms & courses" (`/p/<program>/academics`) on a phone: the courses tab (M17 §4).
  mobileTabs: [
    {
      id: 'academics',
      order: 20,
      title: m.mobile_courses,
      icon: BookOpen,
      component: preloadable(() => import('./mobile/CoursesMobilePage')),
      courses: true,
    },
  ],
  navigationSources: [academicsNavigation],
  commands: [newTermCommand, addCourseCommand],
  overlays: [AddCourseHost, NewTermHost, TermDayWatcher],
  cards: [
    {
      id: 'academics.terms',
      scopes: ['program'],
      title: m.academics_terms,
      description: m.academics_card_terms_description,
      icon: CalendarRange,
      sizes: ['m', 'l', 'xl'],
      defaultSize: 'l',
      component: preloadable(() => import('./cards/TermsCard')),
      headerActions: TermsActions,
      prefetch: prefetchTerms,
      multiple: false,
    },
    {
      id: 'academics.termCourses',
      scopes: ['term'],
      title: m.academics_term_courses,
      description: m.academics_card_term_courses_description,
      icon: ListChecks,
      sizes: ['l', 'xl'],
      defaultSize: 'xl',
      component: preloadable(() => import('./cards/TermCoursesCard')),
      headerActions: preloadable(() => import('./cards/TermCoursesActions')),
      prefetch: prefetchTermCourses,
      multiple: false,
    },
    {
      id: 'academics.courseInfo',
      scopes: ['course'],
      title: m.academics_course_info,
      description: m.academics_card_course_info_description,
      icon: Info,
      sizes: ['m', 'l'],
      defaultSize: 'l',
      component: preloadable(() => import('./cards/CourseInfoCard')),
      prefetch: prefetchCourseInfo,
      multiple: false,
    },
  ],
  defaultBoard: {
    term: [{ card: 'academics.termCourses', size: 'xl' }],
    course: [{ card: 'academics.courseInfo', size: 'l' }],
  },
  settingsSections: [
    {
      id: 'program-basics',
      level: 'program',
      untitled: true,
      group: 'general',
      title: m.academics_settings_basics,
      icon: Info,
      order: 10,
      component: preloadable(() => settings().then((s) => ({ default: s.ProgramBasicsSection }))),
      search: () => searchRows().then((s) => s.programBasics),
      prefetch: settingsPrefetch.program,
    },
    {
      id: 'subject-colors',
      level: 'program',
      group: 'general',
      title: m.academics_settings_subject_colors,
      icon: Palette,
      order: 20,
      component: preloadable(() => settings().then((s) => ({ default: s.SubjectColorsSection }))),
      // The colors are the Program's subjects: data, found by the section's title.
      search: null,
      prefetch: settingsPrefetch.subjectColors,
    },
    {
      id: 'term-basics',
      level: 'term',
      untitled: true,
      group: 'general',
      title: m.academics_settings_basics,
      icon: Info,
      order: 10,
      component: preloadable(() => settings().then((s) => ({ default: s.TermBasicsSection }))),
      search: () => searchRows().then((s) => s.termBasics),
      prefetch: settingsPrefetch.term,
    },
    {
      id: 'course-basics',
      level: 'course',
      untitled: true,
      group: 'general',
      title: m.academics_settings_basics,
      icon: Info,
      order: 10,
      component: preloadable(() => settings().then((s) => ({ default: s.CourseBasicsSection }))),
      search: () => searchRows().then((s) => s.courseBasics),
      prefetch: settingsPrefetch.courseBasics,
    },
    {
      id: 'program-danger',
      level: 'program',
      group: 'general',
      title: m.academics_program_delete,
      untitled: true,
      icon: Trash2,
      order: 900,
      component: preloadable(() => settings().then((s) => ({ default: s.ProgramDangerSection }))),
      search: () => searchRows().then((s) => s.programDanger),
      prefetch: settingsPrefetch.programDanger,
    },
    {
      id: 'term-danger',
      level: 'term',
      group: 'general',
      title: m.academics_term_delete,
      untitled: true,
      icon: Trash2,
      order: 900,
      component: preloadable(() => settings().then((s) => ({ default: s.TermDangerSection }))),
      search: () => searchRows().then((s) => s.termDanger),
      prefetch: settingsPrefetch.term,
    },
    {
      id: 'course-danger',
      level: 'course',
      group: 'general',
      title: m.academics_course_delete,
      untitled: true,
      icon: Trash2,
      order: 900,
      component: preloadable(() => settings().then((s) => ({ default: s.CourseDangerSection }))),
      search: () => searchRows().then((s) => s.courseDanger),
      prefetch: settingsPrefetch.course,
    },
  ],
  uiPrefPrefixes: ['academics.', 'onboarding.'],
  // Programs, terms and courses: what every page opens on: shown at once when opened again, then read again (`app/kept-queries.ts`).
  keptQueries: {
    operations: [
      'academicsProgramList',
      'academicsProgramGet',
      'academicsTermList',
      'academicsTermGet',
      'academicsTermGetWeeks',
      'academicsCourseList',
      'academicsCourseGet',
    ],
    // The current term and its week. One term alone does not tell which is the current one.
    sameDay: ['academicsTermGet'],
    byDate: {
      academicsTermList: (data, today) => termsOn(data as TermList, today),
      academicsTermGetWeeks: (data, today) => weeksOn(data as CalendarInfo, today),
    },
  },
  realtimeInvalidations: {
    ...Object.fromEntries(EVENTS.map((event) => [event, ACADEMICS_QUERIES])),
    'academics.term.updated': [termChangeTargets],
  },
})
