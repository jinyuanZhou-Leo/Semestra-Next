import { filesEntryDeleteMany, filesEntryMoveMany } from '@semestra/api-client'
import { filesItemUpdateMutation } from '@semestra/api-client/react-query'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { FilesItemList } from '@semestra/api-client'
import { invalidateOperations } from '@/app/api'
import { cacheChange, useOptimisticMutation } from '@/app/optimistic'
import { markUpToDate, requestIdOf, withRequestId } from '@/app/own-requests'
import { type Target, folderTree } from './folders'
import { courseFilesOptions, invalidateFiles, itemQueries, organizing, putItem } from './queries'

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
 * The course's list of files with `targets` moved into `folderId`, or deleted (`null`), as the
 * server will have it: a deleted folder takes what is inside it along. Folder counts follow by
 * refetch.
 */
function listChange(
  courseId: string,
  targets: readonly Target[],
  change: { to: string | null } | null,
) {
  const { item_ids: itemIds, folder_ids: folderIds } = entryIds(targets)
  return cacheChange<FilesItemList>({ queryKey: courseFilesOptions(courseId).queryKey }, (list) => {
    if (change) {
      const items = new Set(itemIds)
      const folders = new Set(folderIds)
      return {
        ...list,
        items: list.items.map((i) => (items.has(i.id) ? { ...i, folder_id: change.to } : i)),
        folders: list.folders.map((f) => (folders.has(f.id) ? { ...f, parent_id: change.to } : f)),
      }
    }
    const tree = folderTree(list.folders)
    const goneFolders = new Set(
      list.folders
        .filter(
          (f) =>
            folderIds.includes(f.id) || folderIds.some((id) => tree.ancestors.get(f.id)?.has(id)),
        )
        .map((f) => f.id),
    )
    return {
      ...list,
      items: list.items.filter(
        (i) => !itemIds.includes(i.id) && !(i.folder_id && goneFolders.has(i.folder_id)),
      ),
      folders: list.folders.filter((f) => !goneFolders.has(f.id)),
    }
  })
}

/**
 * Moves files and folders into a folder of the same course (null = its top level), in one
 * request: either all of them move or none do. They move in the list at once, and back with a
 * toast if the server refuses (M00 §4.7). `onDone` runs once the server has moved them (even if
 * the dialog that asked is gone): the page clears its selection then, so rows that come back
 * after a refusal come back still checked.
 */
export function useMoveTargets() {
  const queryClient = useQueryClient()
  return useOptimisticMutation(
    {
      mutationFn: ({
        courseId,
        targets,
        folderId,
      }: {
        courseId: string
        targets: readonly Target[]
        folderId: string | null
        onDone?: () => void
      }) =>
        filesEntryMoveMany({
          path: { course_id: courseId },
          body: { ...entryIds(targets), to_folder_id: folderId },
          throwOnError: true,
        }),
    },
    {
      // Moves and deletes in one course go out in the order they were made; other courses'
      // go out alongside.
      scope: 'files',
      key: ({ courseId }) => courseId,
      changes: ({ courseId, targets, folderId }) => [
        listChange(courseId, targets, { to: folderId }),
      ],
      onSuccess: (_data, { onDone }) => onDone?.(),
      refresh: ({ courseId }) => invalidateFiles(queryClient, courseId),
    },
  )
}

/**
 * Deletes files and folders (with everything in them) in one request: all or none. They leave
 * the list at once, and come back with a toast if the server refuses; `onDone` as for moving.
 */
export function useDeleteTargets() {
  const queryClient = useQueryClient()
  return useOptimisticMutation(
    {
      mutationFn: ({
        courseId,
        targets,
      }: {
        courseId: string
        targets: readonly Target[]
        onDone?: () => void
      }) =>
        filesEntryDeleteMany({
          path: { course_id: courseId },
          body: entryIds(targets),
          throwOnError: true,
        }),
    },
    {
      // Moves and deletes in one course go out in the order they were made; other courses'
      // go out alongside.
      scope: 'files',
      key: ({ courseId }) => courseId,
      changes: ({ courseId, targets }) => [listChange(courseId, targets, null)],
      onSuccess: (_data, { onDone }) => onDone?.(),
      refresh: ({ courseId }) => invalidateFiles(queryClient, courseId),
    },
  )
}
