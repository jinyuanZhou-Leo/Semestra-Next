import type {
  FilesItemList,
  ItemOut,
  OrganizeState,
  PendingOrganizeList,
  PinnedFiles,
  ProcessingSummary,
} from '@semestra/api-client'
import type { QueryClient } from '@tanstack/react-query'
import { FileClock, FileSearch, FileText, FolderOpen, Star } from 'lucide-react'
import {
  defineModule,
  type InvalidationTarget,
  preloadable,
  type QueryKeyPrefix,
  type QueryMatch,
  type RealtimeUpdate,
} from '@/app/extensions'
import { m } from '@/paraglide/messages'
import { organizeLink } from './organizing'
import { prefetchFilesPage, prefetchRecentFiles } from './queries'

const PAGES = ['filesDocumentRead', 'filesDocumentOutline'] as const

type Data = Readonly<Record<string, unknown>>

/** The list of the event's course (every course's when the event has none). */
const courseList = (data: Data): (QueryKeyPrefix | QueryMatch)[] =>
  typeof data.course_id === 'string'
    ? [{ _id: 'filesItemList', path: { course_id: data.course_id } }]
    : ['filesItemList']

/** The lists of the courses a delete names (`course_ids`: one event per delete, M00 §3.8). */
const courseLists = (data: Data): (QueryKeyPrefix | QueryMatch)[] =>
  Array.isArray(data.course_ids)
    ? data.course_ids.map((course_id) => ({ _id: 'filesItemList', path: { course_id } }))
    : ['filesItemList']

/** These queries of the files deleted only. */
const ofItems =
  (operations: readonly QueryKeyPrefix[]) =>
  (data: Data): (QueryKeyPrefix | QueryMatch)[] =>
    Array.isArray(data.item_ids)
      ? data.item_ids.flatMap((item_id) => operations.map((_id) => ({ _id, path: { item_id } })))
      : [...operations]

/** These queries of the event's file only. */
const ofItem =
  (operations: readonly QueryKeyPrefix[]) =>
  (data: Data): (QueryKeyPrefix | QueryMatch)[] =>
    typeof data.item_id === 'string'
      ? operations.map((_id) => ({ _id, path: { item_id: data.item_id } }))
      : [...operations]

/**
 * What each event can change, narrowed by its payload to one course's list and one file's
 * queries: uploading to one course does not refetch the others. Search shows names and files
 * still being processed; a document's pages only change when it is switched or goes away.
 * Deleting a folder or a course takes files whose ids the event does not list.
 */
/**
 * A plan leaves out the files moved or deleted since, and names the folders they would go in;
 * the list of organizing under way counts the files each plan would still move. Both are nearly
 * always empty (the list stays mounted: the status line reads it), and an empty one stays empty
 * until organizing starts, which comes with its own event (`files.organization.updated`). So a
 * change to files refetches only the ones that show some organizing, or have nothing yet: a sync
 * adding hundreds of files does not refetch them for each. A course's plan is only about its own
 * files, so a change in another course (`course_id`, or a delete's `course_ids`) leaves it be.
 * Reading a file changes neither.
 */
function organizing(data: Data, queryClient: QueryClient): QueryMatch[] {
  const courses = Array.isArray(data.course_ids)
    ? (data.course_ids as unknown[])
    : typeof data.course_id === 'string'
      ? [data.course_id]
      : undefined
  const shown = <T>(_id: QueryKeyPrefix, shows: (data: T) => boolean, ofCourse = false) =>
    queryClient
      .getQueriesData<T>({ queryKey: [{ _id }] })
      .filter(
        ([key, value]) =>
          (!ofCourse ||
            courses === undefined ||
            courses.includes((key[0] as { path?: { course_id?: unknown } }).path?.course_id)) &&
          (value === undefined || shows(value)),
      )
      .map(([key]) => key[0] as QueryMatch)
  return [
    ...shown<OrganizeState>(
      'filesOrganizationGet',
      (state) => state.job !== null || state.plan !== null,
      true,
    ),
    // The Program's list of plans under way: any course's change may change what it counts.
    ...shown<PendingOrganizeList>('filesOrganizationList', (list) => list.items.length > 0),
  ]
}

const PROCESS_KINDS = new Set(['files.process', 'files.process_synced'])

/**
 * The files being read (the line's summary, the panel's list) change when one is queued, starts
 * or ends; progress within a file comes through the job's own query (`useJob`). A file starting
 * changes the summary only from "all waiting" to "reading": while it shows files being read, the
 * next one starting changes nothing in it (a sync starts hundreds). One being fetched may have
 * been read before the file started, so it is fetched again too.
 */
function processing(data: Data, queryClient: QueryClient): QueryKeyPrefix[] {
  if (!PROCESS_KINDS.has(data.kind as string)) return []
  if (data.status !== 'running') return ['filesProcessingSummary', 'filesProcessingList']
  if (data.progress !== 0) return []
  const summaryChanges = queryClient
    .getQueryCache()
    .findAll({ queryKey: [{ _id: 'filesProcessingSummary' }] })
    .some(
      ({ state }) =>
        (state.data as ProcessingSummary | undefined)?.waiting !== false ||
        state.fetchStatus === 'fetching',
    )
  return summaryChanges
    ? ['filesProcessingSummary', 'filesProcessingList']
    : ['filesProcessingList']
}

const INVALIDATIONS = {
  'core.job.progress': [processing],
  'files.organization.updated': ['filesOrganizationGet', 'filesOrganizationList'],
  'files.item.created': [courseList, 'filesItemSearch', 'filesUsageGet', 'filesDocumentSearch'],
  // Keeping or removing a local copy changes the storage used.
  'files.item.updated': [
    courseList,
    'filesItemSearch',
    ofItem(['filesItemGet']),
    'filesUsageGet',
    'filesDocumentSearch',
    organizing,
  ],
  'files.item.deleted': [
    courseLists,
    'filesItemSearch',
    ofItems(['filesItemGet', ...PAGES]),
    'filesUsageGet',
    'filesDocumentSearch',
    organizing,
  ],
  // The file's row comes with `files.document.status`; only what was read from it is new.
  'files.document.ready': [ofItem(PAGES), 'filesDocumentSearch'],
  'files.document.failed': ['filesDocumentSearch'],
  'files.folder.created': [courseList],
  'files.folder.updated': [courseList, organizing],
  'files.folder.deleted': [
    courseList,
    organizing,
    'filesItemSearch',
    'filesItemGet',
    'filesUsageGet',
    'filesDocumentSearch',
    ...PAGES,
  ],
  'academics.course.deleted': [
    courseLists,
    'filesItemSearch',
    'filesItemGet',
    'filesUsageGet',
    'filesDocumentSearch',
    ...PAGES,
  ],
} satisfies Record<string, readonly InvalidationTarget[]>

/** Whether `item` is at least as new as `cached` (a list fetched after the event is kept). */
const newer = (item: ItemOut, cached: ItemOut) =>
  Date.parse(item.updated_at) >= Date.parse(cached.updated_at)

/**
 * `item` in place of the cached row with its id, in lists that have an older one; `undefined`
 * (nothing written) for the others.
 */
function replaceIn<L extends { items: ItemOut[] }>(item: ItemOut) {
  return (list: L | undefined) =>
    list?.items.some((row) => row.id === item.id && newer(item, row))
      ? { ...list, items: list.items.map((row) => (row.id === item.id ? item : row)) }
      : undefined
}

/**
 * Reading a file started or ended (`files.document.status`): the event carries the file's row,
 * written into its course's list, the pinned files and the file's own query, so the processing
 * state changes in place with no request. A list that does not have the file yet is left to the
 * refetch of `files.item.created`, and a row changed after the event (`updated_at`) is kept:
 * such a query is left untouched (`undefined`, M00 §4.7).
 */
const putStatus: RealtimeUpdate = (data, queryClient) => {
  const item = data.item as ItemOut
  queryClient.setQueriesData<FilesItemList>(
    { queryKey: [{ _id: 'filesItemList', path: { course_id: item.course_id } }] },
    replaceIn(item),
  )
  queryClient.setQueriesData<PinnedFiles>(
    { queryKey: [{ _id: 'filesItemListPinned' }] },
    replaceIn(item),
  )
  queryClient.setQueriesData<ItemOut>(
    { queryKey: [{ _id: 'filesItemGet', path: { item_id: item.id } }] },
    (cached) => (cached && newer(item, cached) ? item : undefined),
  )
}

/**
 * M07 文件与文档管线: course files and links, previews, and the document pipeline that makes them
 * searchable. Other modules open a cited page with `useCitationOpen` (`./citation-open`) and the
 * preview from `./preview`.
 */
export default defineModule({
  id: 'files',
  kind: 'core',
  name: m.files_name_module,
  description: m.files_description,
  icon: FolderOpen,
  pages: [
    {
      id: 'files',
      scopes: ['course', 'term'],
      title: m.files_nav,
      icon: FolderOpen,
      component: preloadable(() => import('./pages/FilesPage')),
      prefetch: prefetchFilesPage,
      mobile: { component: preloadable(() => import('./mobile/CourseFilesMobile')) },
      order: 30,
    },
  ],
  searchProviders: [
    {
      id: 'files.names',
      title: m.files_nav,
      icon: FileText,
      order: 30,
      search: (query, scope, queryClient) =>
        import('./search').then((search) => search.searchFiles(query, scope, queryClient)),
    },
  ],
  cards: [
    {
      id: 'files.quickOpen',
      scopes: ['term', 'course'],
      title: m.files_card_quick_open,
      description: m.files_card_quick_open_description,
      icon: Star,
      sizes: ['s', 'm', 'l'],
      defaultSize: 's',
      component: preloadable(() => import('./cards/QuickOpenCard')),
      keepTitleWhenSmall: true,
      prefetch: null,
      multiple: true,
      settings: () => import('./cards/quick-open'),
    },
    {
      id: 'files.recent',
      scopes: ['course'],
      title: m.files_card_recent,
      description: m.files_card_recent_description,
      icon: FileClock,
      sizes: ['m'],
      defaultSize: 'm',
      component: preloadable(() => import('./cards/RecentCard')),
      prefetch: prefetchRecentFiles,
      multiple: false,
    },
  ],
  settingsSections: [
    {
      id: 'files',
      level: 'program',
      group: 'files',
      title: m.files_settings_title,
      icon: FileSearch,
      order: 10,
      namespace: 'files',
    },
    {
      id: 'course-files',
      level: 'course',
      group: 'files',
      title: m.files_settings_title,
      icon: FileSearch,
      order: 10,
      namespace: 'files',
    },
  ],
  jobKinds: [
    { kind: 'files.store_copy', title: m.files_job_store_copy },
    { kind: 'files.reindex_vectors', title: m.files_job_reindex },
    { kind: 'files.organize', title: m.files_job_organize, to: (job) => organizeLink(job.result) },
  ],
  statusItems: [
    {
      id: 'files.processing',
      order: 30,
      load: () => import('./processing-line').then((line) => line.useProcessingLine),
    },
    {
      id: 'files.organize',
      order: 35,
      load: () => import('./organize-line').then((line) => line.useOrganizeLine),
    },
  ],
  uiPrefPrefixes: ['files.'],
  // A course's file list: shown at once when opened again, then read again (`app/kept-queries.ts`).
  keptQueries: {
    operations: ['filesItemList'],
  },
  realtimeInvalidations: INVALIDATIONS,
  realtimeUpdates: { 'files.document.status': putStatus },
})
