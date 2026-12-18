import type { FolderOut, ItemOut } from '@semestra/api-client'
import {
  filesFolderCreateMutation,
  filesFolderUpdateMutation,
  filesLinkCreateMutation,
} from '@semestra/api-client/react-query'
import { type QueryClient, useMutation, useQueryClient } from '@tanstack/react-query'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { m } from '@/paraglide/messages'
import { useDeleteTargets, useUpdateItem } from '../actions'
import { type Target, folderTree, itemsInside, targetName } from '../folders'
import { invalidateFiles, putFolder, putUploaded } from '../queries'
import { InfoDialog } from './InfoDialog'
import { MoveDialog } from './MoveDialog'
import { NameDialog } from './NameDialog'

/** The dialog the file page has open, if any. */
export type ItemAction =
  | { kind: 'rename'; target: Target }
  | { kind: 'move'; targets: Target[] }
  | { kind: 'delete'; targets: Target[] }
  | { kind: 'new-folder'; parentId: string | null }
  | { kind: 'new-link'; folderId: string | null }
  | { kind: 'info'; target: Target }

/** Whether the dialog is open, and the page's hook to forget the action once it has closed. */
type Shown = { open: boolean; onOpenChangeComplete: (open: boolean) => void }

/**
 * A folder or link saved from here is written into the course's list with the server's answer,
 * so the dialog closes with the row there (M00 §4.7); the rest of what it changes refetches.
 */
function useFilesMutation<T>(options: T, put: (queryClient: QueryClient, saved: never) => void) {
  const queryClient = useQueryClient()
  return {
    ...options,
    onSuccess: (saved: { course_id: string }) => {
      put(queryClient, saved as never)
      invalidateFiles(queryClient, saved.course_id)
    },
  }
}

const putLink = (queryClient: QueryClient, item: ItemOut) =>
  putUploaded(queryClient, item.course_id, [item])

function DeleteDialog({
  courseId,
  targets,
  folders,
  items,
  onClose,
  onDone,
  ...shown
}: {
  courseId: string
  targets: Target[]
  folders: readonly FolderOut[]
  items: readonly ItemOut[]
  onClose: () => void
  onDone?: () => void
} & Shown) {
  const remove = useDeleteTargets()
  const tree = folderTree(folders)
  const only = targets.length === 1 ? targets[0] : undefined
  const deleted = targets.flatMap((t) =>
    t.type === 'folder' ? itemsInside(t.folder.id, tree, items) : [t.item],
  )
  const fileCount = deleted.length
  // Synced materials are not gone for good: the sync leaves them out from now on, and the sync
  // status lists them to restore.
  const synced = deleted.filter((i) => i.source_kind !== null)
  const provider = synced[0]?.source_name ?? ''
  const description =
    synced.length > 0
      ? synced.length === deleted.length
        ? only?.type === 'item'
          ? m.files_delete_synced_description({ provider })
          : m.files_delete_many_synced_description({ count: fileCount, provider })
        : m.files_delete_mixed_description({ count: fileCount, synced: synced.length, provider })
      : !only
        ? m.files_delete_many_description({ count: fileCount })
        : only.type === 'item'
          ? only.item.kind === 'link'
            ? m.files_delete_link_description()
            : m.files_delete_item_description()
          : fileCount > 0
            ? m.files_delete_folder_with_files_description({ count: fileCount })
            : m.files_delete_folder_description()
  return (
    <ConfirmDialog
      {...shown}
      onOpenChange={(open) => !open && onClose()}
      title={
        only
          ? m.files_delete_title({ name: targetName(only) })
          : m.files_delete_many_title({ count: targets.length })
      }
      description={description}
      confirmLabel={m.common_delete()}
      // They leave the list at once and come back (still checked) with a toast if the server
      // refuses; the selection is cleared once it has deleted them.
      onConfirm={() => {
        remove.mutate({ courseId, targets, onDone })
        onClose()
      }}
    />
  )
}

/** Rename, move, delete, new folder and new link for the file page. */
export function ItemDialogs({
  courseId,
  folders,
  items,
  action,
  onClose,
  onDone,
  ...shown
}: {
  courseId: string
  folders: readonly FolderOut[]
  items: readonly ItemOut[]
  action: ItemAction | null
  onClose: () => void
  /** After a move or delete went through (the page clears its selection). */
  onDone?: () => void
} & Shown) {
  const updateItem = useUpdateItem()
  const updateFolder = useMutation({ ...useFilesMutation(filesFolderUpdateMutation(), putFolder) })
  const createFolder = useMutation({ ...useFilesMutation(filesFolderCreateMutation(), putFolder) })
  const createLink = useMutation({ ...useFilesMutation(filesLinkCreateMutation(), putLink) })
  const close = () => {
    for (const mutation of [updateItem, updateFolder, createFolder, createLink]) mutation.reset()
    onClose()
  }
  if (!action) return null

  if (action.kind === 'info') {
    // The list refreshes under the dialog (a rename, a file's dates), so it shows the latest.
    const { target } = action
    const latest: Target =
      target.type === 'item'
        ? { type: 'item', item: items.find((i) => i.id === target.item.id) ?? target.item }
        : {
            type: 'folder',
            folder: folders.find((f) => f.id === target.folder.id) ?? target.folder,
          }
    return <InfoDialog target={latest} folders={folders} items={items} onClose={close} {...shown} />
  }
  if (action.kind === 'move')
    return (
      <MoveDialog
        courseId={courseId}
        targets={action.targets}
        folders={folders}
        onClose={close}
        onDone={onDone}
        {...shown}
      />
    )
  if (action.kind === 'delete')
    return (
      <DeleteDialog
        courseId={courseId}
        targets={action.targets}
        folders={folders}
        items={items}
        onClose={close}
        onDone={onDone}
        {...shown}
      />
    )

  if (action.kind === 'rename') {
    const { target } = action
    const mutation = target.type === 'item' ? updateItem : updateFolder
    return (
      <NameDialog
        {...shown}
        title={m.files_rename()}
        label={m.files_name()}
        initial={target.type === 'item' ? target.item.display_name : target.folder.name}
        submitLabel={m.common_save()}
        pending={mutation.isPending}
        error={mutation.error}
        onClose={close}
        onSubmit={(name) =>
          target.type === 'item'
            ? updateItem.mutate(
                { path: { item_id: target.item.id }, body: { display_name: name } },
                { onSuccess: close },
              )
            : updateFolder.mutate(
                { path: { folder_id: target.folder.id }, body: { name } },
                { onSuccess: close },
              )
        }
      />
    )
  }

  if (action.kind === 'new-folder') {
    return (
      <NameDialog
        {...shown}
        title={m.files_new_folder()}
        label={m.files_name()}
        initial=""
        submitLabel={m.files_create()}
        pending={createFolder.isPending}
        error={createFolder.error}
        onClose={close}
        onSubmit={(name) =>
          createFolder.mutate(
            { path: { course_id: courseId }, body: { name, parent_id: action.parentId } },
            { onSuccess: close },
          )
        }
      />
    )
  }

  return (
    <NameDialog
      {...shown}
      title={m.files_add_link()}
      label={m.files_link_name()}
      initial=""
      submitLabel={m.files_add_link()}
      extraField={{ label: m.files_link_url(), placeholder: 'https://', required: true }}
      pending={createLink.isPending}
      error={createLink.error}
      onClose={close}
      onSubmit={(name, url) =>
        createLink.mutate(
          {
            path: { course_id: courseId },
            body: { url, display_name: name || null, folder_id: action.folderId },
          },
          { onSuccess: close },
        )
      }
    />
  )
}
