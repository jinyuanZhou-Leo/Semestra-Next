import type { Course, Program } from '@semestra/api-client'
import type { QueryClient, UseQueryOptions } from '@tanstack/react-query'
import type { LucideIcon } from 'lucide-react'
import type { ComponentType, ReactNode } from 'react'
import type { Message } from '@/app/extensions'

/**
 * Extension points defined by the academics module (M02 §5). Other modules contribute through
 * `extensions: { [POINT]: [...] }` in their manifest; read them with `useExtensions<T>(POINT)`.
 */

/**
 * A column of the all-courses table, and optionally of the term's course card.
 * Data that lives in another module's API is loaded with `query`, once for the whole table,
 * and passed to `cell`, `sortValue` and the filters as `data` (undefined until it has loaded).
 */
export type CourseColumn = {
  id: string
  header: Message
  /** Loads what the column shows for a Program; the options come from a generated `…Options()`. */
  // oxlint-disable-next-line no-explicit-any
  query?: (programId: string) => UseQueryOptions<any, any, any, any>
  cell: (course: Course, data?: unknown) => ReactNode
  sortValue?: (course: Course, data?: unknown) => string | number | null
  /** Whether the heading sorts (default yes); no while every value is concealed (hidden grades). */
  canSort?: (data?: unknown) => boolean
  /**
   * The options of this column's filter dropdown above the table (e.g. GPA ≥ 3.5), one chosen at
   * a time. An option whose `available` says no is neither shown nor applied (e.g. GPA filters
   * while GPA is hidden); with no option left the dropdown is not shown.
   */
  filter?: {
    id: string
    /** The option's name; it may use the column's data (e.g. the GPA scale's maximum). */
    label: (data?: unknown) => string
    test: (course: Course, data?: unknown) => boolean
    available?: (data?: unknown) => boolean
  }[]
  /** A number: the heading and cells sit against the right so the digits line up. */
  numeric?: boolean
  /**
   * Whether a course has something in this column. With it, one term's table leaves the column
   * out while no course there has a value (GPA before any course in the term is finished), and
   * waits for the column's data before it shows, so the column never pops in. Not about whether
   * the value is shown: hidden grades still count as values.
   */
  hasValue?: (course: Course, data?: unknown) => boolean
  /** Also shown in the `academics.termCourses` card. */
  showInTermCard?: boolean
  /**
   * The cell in that card, which has no column headers: a placeholder such as "—" means nothing
   * there, so leave it empty. Defaults to `cell`.
   */
  cardCell?: (course: Course, data?: unknown) => ReactNode
  /** Also shown at the end of each row of the phone's course list (M17 §4.1). */
  showOnPhone?: boolean
}

/** A course coming from an import source into the term wizard. */
export type CourseDraft = {
  code?: string
  title: string
  credits?: number
  instructors?: { name: string; email?: string | null; role?: string | null }[]
  description?: string
  /** 2 or more for a year-long course. */
  plannedTerms?: number
  source?: { kind: string; ref: string }
  /** Defined by the source module, e.g. meeting times from an ICS file. */
  extras?: Record<string, unknown>
}

export type TermWizardContext = {
  programId: string
  startDate?: string
  endDate?: string
  /** "Add course" on a term that exists: imports use its real weeks (breaks skipped). */
  termId?: string
  /** Files opened with the desktop app: the import starts with them picked. `into` names the term. */
  opened?: { files: File[]; into: string }
}

/** `onCoursesCreated` gets the ids the wizard created, keyed by draft index. */
export type CreatedCourseMapping = { draft: CourseDraft; courseId: string }[]

export type TermWizardImportSource = {
  id: string
  title: Message
  /** Shown instead of `title` in the menu when the label depends on the Program (M09's platform). */
  Title?: ComponentType<TermWizardContext>
  /** What `Title` reads, loaded with the wizard so the menu label does not change when opened. */
  // oxlint-disable-next-line no-explicit-any
  query?: (programId: string) => UseQueryOptions<any, any, any, any>
  icon: LucideIcon
  description?: Message
  /** Shown instead of `description`: e.g. where an import from this source for this term stands. */
  Detail?: ComponentType<TermWizardContext>
  /** Menu position, lowest first (the Program's LMS leads: it already knows the courses). */
  order?: number
  /**
   * What the source needs set up first (a key an onboarding step `provides`, e.g. `ai.vision`,
   * `lms`). Onboarding lists only sources whose needs are met; elsewhere they gate themselves.
   */
  requires?: string
  /**
   * When the term now running, or the next one, starts and ends as far as the source knows, and
   * whose dates they are ("Canvas"). A Program's first term opens with them filled in (M02 §5.6).
   */
  termDates?: (program: Program, queryClient: QueryClient) => Promise<SuggestedDates | null>
  launch: (ctx: TermWizardContext) => Promise<CourseDraft[]>
  /** Called after the term was created for the drafts of this source that carry `extras`. */
  onCoursesCreated?: (mapping: CreatedCourseMapping) => Promise<void>
  /**
   * A kept draft stores each imported row's `source` and `extras` only (UI state is small);
   * reopening it asks the source for the rest: the full drafts in order, `null` for one whose
   * import is gone (the wizard says so and creates it without what the import brought).
   */
  restore?: (drafts: CourseDraft[]) => Promise<(CourseDraft | null)[]>
  /**
   * The wizard's draft was discarded or created: let go of what the source keeps for a term not
   * made yet in the Program (one draft per Program), so the next wizard starts clean.
   */
  onDraftDiscarded?: (ctx: TermWizardContext) => Promise<void>
}

/**
 * Fills the course's basics from somewhere else, shown above them in the course settings (M08
 * "Read from a file"). It writes the course itself; `onApplied` then reloads the form.
 */
export type CourseInfoFill = {
  id: string
  component: ComponentType<{ programId: string; courseId: string; onApplied: () => void }>
}

/** Extra lines on the course info card, e.g. the linked LMS course (M09). `Row` lays one out. */
export type CourseInfoRowProps = {
  programId: string
  courseId: string
  Row: ComponentType<{ label: string; children: ReactNode }>
}

export type CourseInfoRow = {
  id: string
  order: number
  component: ComponentType<CourseInfoRowProps>
  /**
   * Loads what `component` reads into the query cache (`ensureQueryData`, one step after another
   * when one read depends on the other). The card starts it along with the board and shows its
   * rows once every row's data is in, so a row arriving late does not push the description down.
   */
  prefetch?: (
    course: { programId: string; courseId: string },
    queryClient: QueryClient,
  ) => Promise<unknown>
}

/** Days (`YYYY-MM-DD`) in the Program's time zone. */
export type SuggestedDates = { start: string; end: string; from: string }

/**
 * A row on the Program form (onboarding and "New Program"); its value goes to `program.create`
 * `setup[id]`. Going back to the Program step of onboarding edits the Program that exists, so
 * the field also says how to `apply` a changed value to it.
 */
export type ProgramSetupField = {
  id: string
  order: number
  component: ComponentType<{ value: unknown; onChange: (value: unknown) => void }>
  /**
   * What the Program has, in a few words after " · ", for the summary at the end of onboarding;
   * nothing until it is read.
   */
  Summary?: ComponentType<{ programId: string }>
  apply: (programId: string, value: unknown, queryClient: QueryClient) => Promise<void>
}

/**
 * Moves between onboarding steps; what a step was given is kept when it is left. `back` is absent
 * on the first step, `skip` (the button's text) on steps that cannot be left out.
 */
export type OnboardingNav = { back?: () => void; next: () => void; skip?: string }

export type OnboardingStepProps = {
  programId: string
  nav: OnboardingNav
  /** What the steps have set up so far (`status`), which import sources can `require`. */
  provides: ReadonlySet<string>
}

/** `onOpen` goes back to the step, for a row with nothing set up. */
export type OnboardingSummaryProps = { programId: string; onOpen: () => void }

/**
 * An onboarding step (M02 §5.7). The host's own are language (0), Program (10), first term (500)
 * and done (1000); the ones other modules add go between them and can always be skipped. Steps
 * that set something up come before the term, so what the term wizard offers can use it.
 */
export type OnboardingStep = {
  id: string
  order: number
  icon: LucideIcon
  title: Message
  description: Message
  /** The step, drawn in a `StepFrame` (which has the buttons, also while it loads). */
  component: ComponentType<OnboardingStepProps>
  /** Its line on the done step (`SummaryRow`). */
  summary?: ComponentType<OnboardingSummaryProps>
  /** Leaves the step out where it cannot apply (notifications in a browser without them). */
  available?: () => boolean
  /**
   * What the step has set up, from the server: `offered` false leaves the step out (no LMS on
   * this server); `provides` are the keys import sources can `require` (e.g. `ai.extraction`).
   */
  status?: {
    // oxlint-disable-next-line no-explicit-any
    queries: (programId: string | undefined) => readonly UseQueryOptions<any, any, any, any>[]
    read: (data: readonly unknown[]) => { offered: boolean; provides: readonly string[] }
  }
}

/**
 * A section at the top of the phone's course list (M17 §4.1), above the courses: the grade
 * summary, the LMS sync's open questions. `termId` is the term the list shows.
 */
export type MobileCourseSection = {
  id: string
  order: number
  component: ComponentType<{ programId: string; termId: string | undefined }>
}

/**
 * A section of a course's overview on a phone (M17 §4.1), in `order`: its classes this week, the
 * current grade, the tasks, the platform's page. Renders nothing when it has nothing to show.
 */
export type MobileOverviewSection = {
  id: string
  order: number
  component: ComponentType<{ programId: string; courseId: string }>
}

export const COURSE_COLUMNS = 'academics.courseColumns'
export const MOBILE_OVERVIEW_SECTIONS = 'academics.mobileOverviewSections'
export const MOBILE_COURSE_SECTIONS = 'academics.mobileCourseSections'
export const TERM_WIZARD_IMPORT_SOURCES = 'academics.termWizardImportSources'
export const COURSE_INFO_FILLS = 'academics.courseInfoFills'
export const COURSE_INFO_ROWS = 'academics.courseInfoRows'
export const PROGRAM_SETUP_FIELDS = 'academics.programSetupFields'
export const ONBOARDING_STEPS = 'academics.onboardingSteps'
