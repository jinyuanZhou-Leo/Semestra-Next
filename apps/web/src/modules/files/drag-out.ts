import type { DesktopCopies, DesktopFile } from '@semestra/desktop-bridge'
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
): { files: DesktopFile[]; names: string[]; key: string } {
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
    names: kept.map(({ item }) => item.display_name),
    key: JSON.stringify(kept.map(({ item, folders }) => [item.id, item.updated_at, folders])),
  }
}

/** The copies made last: dragged again, or once they are there, they are not made again. */
let last: { key: string; prepared: Promise<DesktopCopies> } | null = null

function prepare(files: DesktopFile[], key: string): Promise<DesktopCopies> {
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

/** At most this many names in a message. */
const NAMED = 3

function sayMissing(names: readonly string[]) {
  const some = names.slice(0, NAMED).join(', ')
  toast.error(
    m.files_drag_missing({
      names: names.length > NAMED ? `${some}, …` : some,
      count: names.length,
    }),
    { duration: 10_000 },
  )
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
  const { files, names, key } = filesOf(targets, tree, items)
  // As text: what is dragged stays the same through a drag, whatever is rendered again.
  const wanted = JSON.stringify({ files, names })
  useEffect(() => {
    const app = desktopApp()?.files
    const asked = JSON.parse(wanted) as { files: DesktopFile[]; names: string[] }
    if (!app || asked.files.length === 0) return
    let outside = false
    let state: 'here' | 'preparing' | 'ready' | 'done' = 'here'
    let prepared: DesktopCopies = { id: '', missing: [] }

    const handOver = async () => {
      state = 'done'
      out = { courseId, targets }
      // The one here ends first: the page hears nothing more of the pointer.
      document.dispatchEvent(new PointerEvent('pointercancel'))
      const { id, missing } = prepared
      const dragged = await app.drag(id).catch(() => false)
      // Cleaned up meanwhile; or the next time may get the others too.
      if (!dragged || missing.length > 0) last = null
      if (!dragged) toast.info(m.files_drag_not_ready())
      else if (missing.length > 0) sayMissing(missing.map((place) => asked.names[place]!))
    }
    const leave = () => {
      outside = true
      if (state === 'ready') void handOver()
      if (state !== 'here') return
      state = 'preparing'
      prepare(asked.files, key).then(
        (copies) => {
          prepared = copies
          if (state !== 'preparing') return
          state = 'ready'
          if (outside) void handOver()
        },
        () => {
          // Back in the window it is a move, which needs no copies; leaving again tries again.
          if (state === 'preparing') state = outside ? 'done' : 'here'
          if (outside) toast.error(m.files_drag_failed())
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
