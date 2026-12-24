import { desktopApp } from '@/lib/desktop'
import type { PreviewTarget } from './preview'

// The preview in a window of its own, in the desktop app (M19 §6): one for each file.

const SIZE = { width: 1080, height: 800 }

/** Opens it, or brings it forward and shows `target` there. */
export function openPreviewWindow({ itemId, page, terms }: PreviewTarget, programId?: string) {
  const search = new URLSearchParams()
  if (page !== undefined) search.set('page', String(page))
  for (const term of terms ?? []) search.append('term', term)
  // Tells one opening from the next: the same page again is shown again.
  search.set('at', String(Date.now()))
  const path = programId ? `${itemId}/${programId}` : itemId
  void desktopApp()?.openWindow({ ...SIZE, url: `/window/file/${path}?${search}` })
}

/** What the window was opened for, out of its address. */
export function previewOfWindow(itemId: string, searchStr: string): PreviewTarget {
  const search = new URLSearchParams(searchStr)
  const terms = search.getAll('term')
  return {
    itemId,
    page: Number(search.get('page')) || undefined,
    terms: terms.length > 0 ? terms : undefined,
  }
}

/** The preview of a file of a course on its platform. */
export function openCanvasFileWindow(programId: string, courseId: string, fileId: string) {
  const url = `/window/canvas-file/${encodeURIComponent(fileId)}/${programId}/${courseId}`
  void desktopApp()?.openWindow({ ...SIZE, url })
}
