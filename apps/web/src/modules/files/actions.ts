import { filesEntryDeleteMany, filesEntryMoveMany } from '@semestra/api-client'
import { filesItemUpdateMutation } from '@semestra/api-client/react-query'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { markUpToDate, requestIdOf, withRequestId } from '@/app/own-requests'
import type { Target } from './folders'
import { invalidateFiles, itemQueries, putItem } from './queries'

/**
 * Renames or pins one file: the answer is its new row, written where the row is cached
 * (`putItem`) instead of refetching the course's files, so the row changes in place and nothing
 * else is fetched (the storage used, the files being read, organizing stay as they are). Its
 * echo (`files.item.updated`, M00 §4.7) skips the course's list and the file's query; what else
 * the change shows (search results, the pinned files) it refetches if a page shows them.
 */
export function useUpdateItem() {
  const queryClient = useQueryClient()
  return useMutation({
    ...withRequestId(filesItemUpdateMutation()),
    onSuccess: (saved, variables) => {
      putItem(queryClient, saved)
      const { list, own } = itemQueries(saved)
      for (const filters of [list, own]) markUpToDate(queryClient, requestIdOf(variables), filters)
    },
  })
}

/** The ids of `targets`, split the way the API takes them. */
function entryIds(targets: readonly Target[]) {
  return {
    item_ids: targets.flatMap((t) => (t.type === 'item' ? [t.item.id] : [])),
    folder_ids: targets.flatMap((t) => (t.type === 'folder' ? [t.folder.id] : [])),
  }
}

/**
 * Moves files and folders into a folder of the same course (null = its top level), in one
 * request: either all of them move or none do.
 */
export function useMoveTargets() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      courseId,
      targets,
      folderId,
    }: {
      courseId: string
      targets: readonly Target[]
      folderId: string | null
    }) =>
      filesEntryMoveMany({
        path: { course_id: courseId },
        body: { ...entryIds(targets), to_folder_id: folderId },
        throwOnError: true,
      }),
    onSuccess: (_data, { courseId }) => invalidateFiles(queryClient, courseId),
  })
}

/** Deletes files and folders (with everything in them) in one request: all or none. */
export function useDeleteTargets() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ courseId, targets }: { courseId: string; targets: readonly Target[] }) =>
      filesEntryDeleteMany({
        path: { course_id: courseId },
        body: entryIds(targets),
        throwOnError: true,
      }),
    onSuccess: (_data, { courseId }) => invalidateFiles(queryClient, courseId),
  })
}
