import { filesEntryDeleteMany, filesEntryMoveMany } from '@semestra/api-client'
import { filesItemUpdateMutation } from '@semestra/api-client/react-query'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { invalidateOperations } from '@/app/api'
import { markUpToDate, requestIdOf, withRequestId } from '@/app/own-requests'
import type { Target } from './folders'
import { invalidateFiles, itemQueries, organizing, putItem } from './queries'

/**
 * Renames or pins one file: the answer is its new row, written where the row is cached
 * (`putItem`) instead of refetching the course's files, so the row changes in place and nothing
 * else is fetched (the storage used, the files being read, organizing stay as they are). What
 * else the change shows is refetched at once where it is shown (M00 §4.7): a pin adds the file to
 * the pinned files or takes it off, a new name shows in search results and in the plan of organizing under way. Its echo
 * (`files.item.updated`) then refetches none of these.
 */
export function useUpdateItem() {
  const queryClient = useQueryClient()
  return useMutation({
    ...withRequestId(filesItemUpdateMutation()),
    onSuccess: (saved, variables) => {
      putItem(queryClient, saved)
      const { list, own, pinned } = itemQueries(saved)
      for (const filters of [list, own]) markUpToDate(queryClient, requestIdOf(variables), filters)
      const { body } = variables
      if (body.pinned != null) void queryClient.invalidateQueries(pinned)
      if (body.display_name != null) {
        void invalidateOperations(queryClient, ['filesItemSearch', 'filesDocumentSearch'])
        // What organizing shows (a plan's file names), as the event would refetch it.
        for (const match of organizing({ course_id: saved.course_id }, queryClient))
          void queryClient.invalidateQueries({ queryKey: [match] })
      }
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
