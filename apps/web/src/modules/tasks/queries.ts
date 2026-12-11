import type { Task } from '@semestra/api-client'
import {
  settingsValueGetOptions,
  tasksItemCountOptions,
  tasksItemQueryOptions,
  tasksListListOptions,
} from '@semestra/api-client/react-query'
import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { useProgram } from '@/modules/academics/queries'
import { todayIn } from '@/modules/schedule/time'
import { type ModuleManifest, type Scope, preloadExtensions } from '@/app/extensions'
import { FIELD_ORIGINS } from '@/components/field-origins'
import { readUiPref } from '@/app/ui-pref'
import {
  type SortKey,
  type Selection,
  TASK_DETAIL_SECTIONS,
  parseSelection,
  selectionKey,
} from './types'

const STALE = 15_000

/** What the tasks page remembers about a list: its sort, and whether the finished are open. */
export type ViewPref = { sort: SortKey; doneOpen: boolean | null }
export const DEFAULT_VIEW_PREF: ViewPref = { sort: 'manual', doneOpen: null }
/** Tasks loaded at a time; "Show more" loads the next as many. */
export const TASKS_PAGE = 500
export const DONE_PAGE = 200

/** UI state keys of the tasks page: the list shown (per scope) and its sort (per scope and list). */
export const TASK_SELECTION_PREF = 'tasks.selection'
export const DEFAULT_SELECTION_PREF = 'all'
export const TASK_VIEW_PREF = 'tasks.view'
export const taskScopeId = (scope: TaskScope) => scope.courseId ?? scope.termId ?? scope.programId
export const taskViewPrefScope = (scopeId: string, selection: Selection) =>
  `${scopeId}.${selectionKey(selection)}`

/**
 * The page's main list (open tasks of the selection): the one query the page's first render reads
 * and the prefetch starts, so both come from here. `limits` are how many rows are loaded now.
 */
export function openListQuery(
  selection: Selection,
  sort: SortKey,
  limits = { open: TASKS_PAGE, done: DONE_PAGE },
): TasksQuery {
  const completedView = selection.kind === 'smart' && selection.view === 'completed'
  return { sort, completed: 'hide', limit: completedView ? limits.done : limits.open }
}

/** What a tasks view is limited to: a Program, plus a term or a course. */
export type TaskScope = { programId: string; termId?: string; courseId?: string }

function taskListsOptions(programId: string) {
  return { ...tasksListListOptions({ path: { program_id: programId } }), staleTime: STALE }
}

export function useTaskLists(programId: string) {
  return useQuery({ ...taskListsOptions(programId), enabled: programId !== '' })
}

function taskCountsOptions(scope: TaskScope) {
  return {
    ...tasksItemCountOptions({
      path: { program_id: scope.programId },
      query: { term_id: scope.termId, course_id: scope.courseId },
    }),
    staleTime: STALE,
  }
}

/** The counter card's data (`CardContribution.prefetch`). */
export function prefetchTaskCounts(scope: Scope, queryClient: QueryClient) {
  void queryClient.prefetchQuery(
    taskCountsOptions({
      programId: scope.programId,
      termId: scope.kind === 'term' ? scope.termId : undefined,
    }),
  )
}

/**
 * The list card's data (`CardContribution.prefetch`). Which tasks it shows is the card's own
 * setting, so only the Program's task settings start ahead.
 */
export function prefetchTaskList(scope: Scope, queryClient: QueryClient) {
  void queryClient.prefetchQuery(taskSettingsOptions(scope.programId))
}

export function useTaskCounts(scope: TaskScope) {
  return useQuery(taskCountsOptions(scope))
}

export type TasksQuery = { sort: SortKey; completed: 'hide' | 'only'; limit?: number }

/**
 * The tasks of a selection (smart list, Unsorted or list) within a scope: the open ones, or with
 * `completed: 'only'` the finished ones the selection would show. The first `limit` of them;
 * `total` counts them all.
 */
export function tasksOptions(
  scope: TaskScope,
  selection: Selection,
  { sort, completed, limit = 500 }: TasksQuery,
) {
  return tasksItemQueryOptions({
    path: { program_id: scope.programId },
    query: {
      view:
        selection.kind === 'smart' ? selection.view : selection.kind === 'inbox' ? 'inbox' : 'all',
      list_id: selection.kind === 'list' ? selection.listId : undefined,
      term_id: scope.termId,
      course_id: selection.kind === 'course' ? selection.courseId : scope.courseId,
      sort,
      completed: completed === 'only' ? 'only' : undefined,
      limit,
    },
  })
}

export function useTasks(
  scope: TaskScope,
  selection: Selection,
  query: TasksQuery,
  enabled = true,
) {
  const options = tasksOptions(scope, selection, query)
  return useQuery({
    ...options,
    staleTime: STALE,
    enabled,
    // Showing more keeps the rows already shown while the longer page loads; any other change
    // (another list, sort or scope) starts empty rather than showing the wrong tasks.
    placeholderData: (previous, previousQuery) =>
      previousQuery && sameButLimit(previousQuery.queryKey, options.queryKey)
        ? previous
        : undefined,
  })
}

function sameButLimit(a: readonly unknown[], b: readonly unknown[]): boolean {
  const strip = (key: readonly unknown[]) => {
    const head = key[0] as KeyHead
    const { limit: _limit, ...query } = head?.query ?? {}
    return JSON.stringify([{ ...head, query }, ...key.slice(1)])
  }
  return strip(a) === strip(b)
}

/** The unfinished tasks due today or overdue, for the Today card (of a term: that term's). */
export function todayTasksOptions(programId: string, termId?: string) {
  return {
    ...tasksItemQueryOptions({
      path: { program_id: programId },
      query: { view: 'today', term_id: termId, sort: 'due', limit: 100 },
    }),
    staleTime: STALE,
  }
}

export function useTodayTasks(programId: string, termId?: string) {
  return useQuery(todayTasksOptions(programId, termId))
}

/** The unfinished tasks due between two dates, both included (the phone's Today, M17). */
export function useTasksDueBetween(programId: string, from: string, to: string) {
  return useQuery({
    ...tasksItemQueryOptions({
      path: { program_id: programId },
      query: { view: 'scheduled', due_from: from, due_to: to, sort: 'due', limit: 100 },
    }),
    staleTime: STALE,
  })
}

/** A course's to-dos, done ones included: one request for every row of a course's table. */
export function courseTasksOptions(programId: string, courseId: string) {
  return tasksItemQueryOptions({
    path: { program_id: programId },
    query: { course_id: courseId, completed: 'include', limit: 500 },
  })
}

/** The Today card's data (`CardContribution.prefetch`). */
export function prefetchTodayTasks(scope: Scope, queryClient: QueryClient) {
  const termId = scope.kind === 'term' ? scope.termId : undefined
  void queryClient.prefetchQuery(todayTasksOptions(scope.programId, termId))
}

type KeyHead = { _id?: unknown; query?: Record<string, unknown> } | undefined

function operationId(queryKey: readonly unknown[]): string {
  // oxlint-disable-next-line no-underscore-dangle -- hey-api's query key field
  return String((queryKey[0] as KeyHead)?._id ?? '')
}

/** Reading the task-list query keys the generated client builds. */
export const taskQueryKeys = {
  isItemQuery: (queryKey: readonly unknown[]) => operationId(queryKey) === 'tasksItemQuery',
  params: (queryKey: readonly unknown[]) =>
    ((queryKey[0] as KeyHead)?.query ?? {}) as {
      view?: string
      completed?: 'exclude' | 'include' | 'only'
      sort?: string
    },
}

/** Refetch everything the tasks module shows, after a change made from this tab. */
export function invalidateTasks(queryClient: QueryClient) {
  return queryClient.invalidateQueries({
    predicate: (query) => operationId(query.queryKey).startsWith('tasks'),
  })
}

export type { Task }

export type TaskSettings = {
  default_priority: Task['priority']
  show_completed_in_lists: boolean
  smart_parsing: boolean
}

export const DEFAULT_TASK_SETTINGS: TaskSettings = {
  default_priority: 'none',
  show_completed_in_lists: false,
  smart_parsing: true,
}

function taskSettingsOptions(programId: string) {
  return {
    ...settingsValueGetOptions({
      path: { namespace: 'tasks' },
      query: { scope_type: 'program', scope_id: programId },
    }),
    staleTime: STALE,
  }
}

/** The `tasks` namespace (M11), resolved for a Program. */
export function useTaskSettings(programId: string): TaskSettings {
  return useTaskSettingsState(programId).settings
}

/** The settings, and whether they have arrived (the defaults stand in until then). */
export function useTaskSettingsState(programId: string): {
  settings: TaskSettings
  loaded: boolean
} {
  const query = useQuery(taskSettingsOptions(programId))
  const values = query.data?.values as Partial<TaskSettings> | undefined
  return { settings: { ...DEFAULT_TASK_SETTINGS, ...values }, loaded: !query.isPending }
}

function deviceTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}

/** The Program's time zone, which the backend counts today and overdue in. */
export function useProgramTimezone(programId: string): string {
  return useProgram(programId).data?.timezone ?? deviceTimeZone()
}

/**
 * Today's date in the Program's time zone. It moves on when the day does, even on a page left
 * open: the tasks are then read again (what is due today, overdue and counted changes with the
 * day), and callers mark overdue ones with `isOverdue(task, today)`.
 */
export function useProgramToday(programId: string): string {
  const timezone = useProgramTimezone(programId)
  // The snapshot is the day itself, so the page re-renders when the day changes, not at each look.
  const today = useSyncExternalStore(watchDay, () => todayIn(timezone, Date.now()))
  const queryClient = useQueryClient()
  const seen = useRef(today)
  useEffect(() => {
    if (seen.current === today) return
    seen.current = today
    void invalidateTasks(queryClient)
  }, [today, queryClient])
  return today
}

/** How often the day is looked at: a day is noticed within this long after midnight. */
export const DAY_CHECK_MS = 30_000

function watchDay(onChange: () => void): () => void {
  const timer = window.setInterval(onChange, DAY_CHECK_MS)
  return () => window.clearInterval(timer)
}

/**
 * `PageContribution.prefetch` of the tasks page: what other modules show in a task's details
 * (its sections and the buttons beside its fields), so the details open whole. Not for a
 * hovered link, which may never be followed.
 */
export function prefetchTasksPage(
  scope: Scope,
  queryClient: QueryClient,
  { preload, modules }: { preload: boolean; modules: readonly ModuleManifest[] },
) {
  if (preload) return
  void preloadExtensions(modules, TASK_DETAIL_SECTIONS)
  void preloadExtensions(modules, FIELD_ORIGINS)
  const taskScope: TaskScope = {
    programId: scope.programId,
    termId: scope.kind === 'term' ? scope.termId : undefined,
    courseId: scope.kind === 'course' ? scope.courseId : undefined,
  }
  void queryClient.prefetchQuery(taskListsOptions(scope.programId))
  void queryClient.prefetchQuery(taskCountsOptions(taskScope))
  void queryClient.prefetchQuery(taskSettingsOptions(scope.programId))
  void prefetchOpenTasks(queryClient, taskScope)
}

/** The page's main list, for the list and sort it remembers. */
async function prefetchOpenTasks(queryClient: QueryClient, scope: TaskScope) {
  const scopeId = taskScopeId(scope)
  const selection = parseSelection(
    (await readUiPref<string>(queryClient, `${TASK_SELECTION_PREF}.${scopeId}`)) ??
      DEFAULT_SELECTION_PREF,
  )
  const view = await readUiPref<ViewPref>(
    queryClient,
    `${TASK_VIEW_PREF}.${taskViewPrefScope(scopeId, selection)}`,
  )
  await queryClient.prefetchQuery({
    ...tasksOptions(
      scope,
      selection,
      openListQuery(selection, view?.sort ?? DEFAULT_VIEW_PREF.sort),
    ),
    staleTime: STALE,
  })
}
