import { client, filesItemList } from '@semestra/api-client'
import type { FilesItemList, ItemOut, PinnedFiles } from '@semestra/api-client'
import {
  filesItemGetOptions,
  filesItemListQueryKey,
  filesUsageGetOptions,
} from '@semestra/api-client/react-query'
import { type QueryClient, type QueryFilters, queryOptions, useQuery } from '@tanstack/react-query'
import { preload, type Scope } from '@/app/extensions'
import { courseListOptions, coursesOfTerm } from '@/modules/academics/queries'
import type { Target } from './folders'
import { OrganizeDialog } from './on-demand'
import { PreviewDialog } from './preview'

const PAGE_SIZE = 500

/** Every file and folder of a course, following the list's pages. */
async function fetchCourseFiles(courseId: string, signal?: AbortSignal): Promise<FilesItemList> {
  const items: FilesItemList['items'] = []
  let folders: FilesItemList['folders'] = []
  let cursor: string | null = null
  do {
    // oxlint-disable-next-line no-await-in-loop -- each page needs the previous page's cursor
    const { data }: { data: FilesItemList } = await filesItemList({
      path: { course_id: courseId },
      query: { recursive: true, limit: PAGE_SIZE, sort: 'name', cursor },
      signal,
      throwOnError: true,
    })
    folders = data.folders
    items.push(...data.items)
    cursor = data.next_cursor ?? null
  } while (cursor)
  return { folders, items, next_cursor: null }
}

/**
 * Everything in a course (all folders): folders are browsed on the client, which also gives the
 * name filter and the duplicate check the whole course without more requests.
 */
export function courseFilesOptions(courseId: string) {
  return queryOptions({
    queryKey: filesItemListQueryKey({ path: { course_id: courseId }, query: { recursive: true } }),
    queryFn: ({ signal }) => fetchCourseFiles(courseId, signal),
  })
}

/** The recent files card's data (`CardContribution.prefetch`). */
export function prefetchRecentFiles(scope: Scope, queryClient: QueryClient) {
  if (scope.kind === 'course') void queryClient.prefetchQuery(courseFilesOptions(scope.courseId))
}

export function useCourseFiles(courseId: string) {
  return useQuery({ ...courseFilesOptions(courseId), enabled: Boolean(courseId) })
}

/**
 * The files page's data, started with its code (`PageContribution.prefetch`); an address that
 * opens a file (`?file=`) or the organizing (`?organize=true`) starts that dialog's code too, so
 * it shows with the page.
 */
export function prefetchFilesPage(
  scope: Scope,
  queryClient: QueryClient,
  { preload: hovered, search }: { preload: boolean; search?: Record<string, unknown> },
) {
  if (!hovered && typeof search?.file === 'string') void preload(PreviewDialog)
  if (!hovered && String(search?.organize) === 'true') void preload(OrganizeDialog)
  if (scope.kind === 'course') {
    void queryClient.prefetchQuery(courseFilesOptions(scope.courseId))
    return
  }
  if (scope.kind !== 'term') return
  const { termId } = scope
  // A hovered link gets the course list only: every course's files wait for the click.
  if (hovered) {
    void queryClient.prefetchQuery(courseListOptions(scope.programId, termId))
    return
  }
  queryClient
    .fetchQuery(courseListOptions(scope.programId, termId))
    .then((list) => {
      for (const course of coursesOfTerm(list.items, termId)) {
        void queryClient.prefetchQuery(courseFilesOptions(course.id))
      }
    })
    .catch(() => undefined)
}

export function useFileItem(itemId: string | null | undefined) {
  return useQuery({
    ...filesItemGetOptions({ path: { item_id: itemId ?? '' } }),
    enabled: Boolean(itemId),
  })
}

export function useFilesUsage() {
  return useQuery(filesUsageGetOptions())
}

type FilesKey = { _id?: unknown; path?: { course_id?: unknown } }

/**
 * What a change to one course's files made from this tab can affect: that course's list, and
 * the file, search and storage queries (other courses' lists stay).
 */
export function filesOfCourse(courseId: string): QueryFilters {
  return {
    predicate: (query) => {
      const key = query.queryKey[0] as FilesKey | undefined
      // oxlint-disable-next-line no-underscore-dangle -- hey-api's query key field
      const id = String(key?._id ?? '')
      if (id === 'filesItemList') return key?.path?.course_id === courseId
      return id.startsWith('files')
    },
  }
}

/** Refetch what a change to one course's files made from this tab can affect. */
export function invalidateFiles(queryClient: QueryClient, courseId: string) {
  return queryClient.invalidateQueries(filesOfCourse(courseId))
}

/**
 * An upload's answer put in its course's list (and its folder's count), so each file shows as
 * soon as it is in; a file the list already has (fetched after the upload) is left as it is.
 */
export function putUploaded(queryClient: QueryClient, courseId: string, uploaded: ItemOut[]) {
  queryClient.setQueryData(courseFilesOptions(courseId).queryKey, (list) => {
    if (!list) return list
    const fresh = uploaded.filter((item) => !list.items.some((row) => row.id === item.id))
    if (fresh.length === 0) return list
    const added = new Map<string, number>()
    for (const { folder_id } of fresh)
      if (folder_id) added.set(folder_id, (added.get(folder_id) ?? 0) + 1)
    return {
      ...list,
      items: [...list.items, ...fresh],
      folders: list.folders.map((folder) => {
        const more = added.get(folder.id)
        return more ? { ...folder, item_count: folder.item_count + more } : folder
      }),
    }
  })
}

/** Whether `item` is at least as new as `cached` (a list fetched after it is kept). */
const newer = (item: ItemOut, cached: ItemOut) =>
  Date.parse(item.updated_at) >= Date.parse(cached.updated_at)

/**
 * `item` in place of the cached row with its id, in lists that have an older one; `undefined`
 * (nothing written) for the others: writing a list back as it was would count as a fresh answer
 * and clear its invalidation (M00 §4.7).
 */
function replaceIn<L extends { items: ItemOut[] }>(item: ItemOut) {
  return (list: L | undefined) =>
    list?.items.some((row) => row.id === item.id && newer(item, row))
      ? { ...list, items: list.items.map((row) => (row.id === item.id ? item : row)) }
      : undefined
}

/** Where a file's row is cached: its course's list, the pinned files and its own query. */
export function itemQueries(item: Pick<ItemOut, 'id' | 'course_id'>) {
  return {
    list: { queryKey: [{ _id: 'filesItemList', path: { course_id: item.course_id } }] },
    pinned: { queryKey: [{ _id: 'filesItemListPinned' }] },
    own: { queryKey: [{ _id: 'filesItemGet', path: { item_id: item.id } }] },
  } satisfies Record<string, QueryFilters>
}

/**
 * A file's new row (an answer, or an event that carries it) written where it is cached
 * (`itemQueries`), with no request. A list that does not have the file is left alone (a pin
 * does not add it to the pinned files: their echo refetches them), and so is a row changed
 * after this one (`updated_at`).
 */
export function putItem(queryClient: QueryClient, item: ItemOut) {
  const { list, pinned, own } = itemQueries(item)
  queryClient.setQueriesData<FilesItemList>(list, replaceIn(item))
  queryClient.setQueriesData<PinnedFiles>(pinned, replaceIn(item))
  queryClient.setQueriesData<ItemOut>(own, (cached) =>
    cached && newer(item, cached) ? item : undefined,
  )
}

/** Address of a file's bytes, for links, `<img>` and the PDF viewer (cookies authenticate it). */
export function contentUrl(itemId: string, disposition: 'inline' | 'attachment' = 'inline') {
  return client.buildUrl({
    url: '/files/{item_id}/content',
    path: { item_id: itemId },
    query: { disposition },
  })
}

/**
 * What downloading the chosen files and folders means: one file is fetched as it is (`url`), anything
 * more is asked for as a zip (`downloadArchive`). Null when there is nothing to download (only
 * links).
 */
export function downloadTarget(
  courseId: string,
  targets: readonly Target[],
):
  | { archive: false; url: string }
  | { archive: true; courseId: string; itemIds: string[]; folderIds: string[] }
  | null {
  const items = targets.flatMap((t) =>
    t.type === 'item' && t.item.kind === 'file' ? [t.item] : [],
  )
  const folders = targets.flatMap((t) => (t.type === 'folder' ? [t.folder.id] : []))
  const [only] = items
  if (only && items.length === 1 && folders.length === 0) {
    return { archive: false, url: contentUrl(only.id, 'attachment') }
  }
  if (items.length === 0 && folders.length === 0) return null
  return { archive: true, courseId, itemIds: items.map((i) => i.id), folderIds: folders }
}

/** A small picture of one page of a processed file (only when `doc_status` is ready). */
export function pageImageUrl(itemId: string, page: number) {
  return client.buildUrl({
    url: '/files/{item_id}/pages/{page}.png',
    path: { item_id: itemId, page },
  })
}
