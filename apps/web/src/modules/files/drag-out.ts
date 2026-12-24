import type { DesktopFile } from '@semestra/desktop-bridge'
import type { ItemOut } from '@semestra/api-client'
import { useEffect } from 'react'
import { toast } from 'sonner'
import { desktopApp } from '@/lib/desktop'
import { m } from '@/paraglide/messages'
import { type FolderTree, type Target, itemsInside, pathTo } from './folders'
import { contentUrl } from './queries'

/**
 * In the desktop app, files dragged out of the window go on to other apps as copies (M07 §6.1).
 * Inside it they move between folders; the drag becomes one of the system at the window's edge.
 */

/** The files to copy for what is dragged; a folder's keep their places in it. Links have none. */
function filesOf(
  targets: readonly Target[],
  tree: FolderTree,
  items: readonly ItemOut[],
): { files: DesktopFile[]; key: string } {
  const found = targets.flatMap((target): { item: ItemOut; folders?: string[] }[] => {
    if (target.type === 'item') return [{ item: target.item }]
    const above = pathTo(target.folder.id, tree).length - 1
    return itemsInside(target.folder.id, tree, items).map((item) => ({
      item,
      folders: pathTo(item.folder_id, tree)
        .slice(above)
        .map((folder) => folder.name),
    }))
  })
  const kept = found.filter(({ item }) => item.kind === 'file')
  return {
    files: kept.map(({ item, folders }) => ({ url: contentUrl(item.id, 'attachment'), folders })),
    key: JSON.stringify(kept.map(({ item, folders }) => [item.id, item.updated_at, folders])),
  }
}

/** The copies made last: dragged again, or once they are there, they are not made again. */
let last: { key: string; prepared: Promise<string> } | null = null

function prepare(files: DesktopFile[], key: string): Promise<string> {
  if (last?.key !== key) {
    const prepared = desktopApp()!.files!.prepareDrag(files)
    last = { key, prepared }
    prepared.catch(() => {
      if (last?.prepared === prepared) last = null
    })
  }
  return last!.prepared
}

/** What was dragged out last, to know it when it is dropped on a folder here after all. */
let out: { courseId: string; targets: readonly Target[] } | null = null

/**
 * The entries of the course whose copies these are, if they were the last dragged out of it; the
 * app tells. Null at once when nothing was.
 */
export function draggedBack(
  courseId: string,
  files: readonly File[],
): Promise<readonly Target[] | null> | null {
  const app = desktopApp()?.files
  const dragged = out
  if (!app || dragged?.courseId !== courseId) return null
  return app.areCopies([...files]).then((copies) => (copies ? dragged.targets : null))
}

const atEdge = ({ clientX: x, clientY: y }: PointerEvent) =>
  x <= 0 || y <= 0 || x >= window.innerWidth - 1 || y >= window.innerHeight - 1

/** Hands a drag that leaves the window on to the system. `targets` is empty while there is none. */
export function useDragOut(
  courseId: string,
  targets: readonly Target[],
  tree: FolderTree,
  items: readonly ItemOut[],
) {
  const { files, key } = filesOf(targets, tree, items)
  // As text: what is dragged stays the same through a drag, whatever is rendered again.
  const wanted = JSON.stringify(files)
  useEffect(() => {
    const app = desktopApp()?.files
    const asked = JSON.parse(wanted) as DesktopFile[]
    if (!app || asked.length === 0) return
    let outside = false
    let state: 'here' | 'preparing' | 'ready' | 'done' = 'here'
    let prepared = ''

    const handOver = async () => {
      state = 'done'
      out = { courseId, targets }
      // The one here ends first: the page hears nothing more of the pointer.
      document.dispatchEvent(new PointerEvent('pointercancel'))
      if (await app.drag(prepared).catch(() => false)) return
      last = null // cleaned up meanwhile
      toast.info(m.files_drag_not_ready())
    }
    const leave = () => {
      outside = true
      if (state === 'ready') void handOver()
      if (state !== 'here') return
      state = 'preparing'
      prepare(asked, key).then(
        (id) => {
          prepared = id
          if (state !== 'preparing') return
          state = 'ready'
          if (outside) void handOver()
        },
        () => {
          if (state === 'preparing') state = 'done'
          toast.error(m.files_drag_failed())
        },
      )
    }
    const move = (event: PointerEvent) => {
      if (atEdge(event)) leave()
      else outside = false
    }
    const drop = () => {
      if (outside && state === 'preparing') toast.info(m.files_drag_not_ready())
    }
    document.addEventListener('pointermove', move)
    document.addEventListener('pointerup', drop)
    // Another window came to the front, under the pointer.
    window.addEventListener('blur', leave)
    return () => {
      state = 'done'
      document.removeEventListener('pointermove', move)
      document.removeEventListener('pointerup', drop)
      window.removeEventListener('blur', leave)
    }
  }, [courseId, targets, wanted, key])
}
