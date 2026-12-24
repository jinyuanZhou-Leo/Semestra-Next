import { type ReactNode, useEffect, useEffectEvent } from 'react'
import type { DialogTargetProps } from '@/lib/dialog-target'
import { openCanvasFileWindow } from '@/modules/files/preview-window'
import { useCanvasPage } from '../context'

/** The preview dialog's place in the desktop app, which opens the file's window (M19 §6). */
export function FilePreviewDialog({
  fileId,
  open,
  onOpenChange,
  onOpenChangeComplete,
}: { fileId: string | null } & DialogTargetProps): ReactNode {
  const { programId, courseId } = useCanvasPage()
  const show = useEffectEvent(() => {
    if (fileId) openCanvasFileWindow(programId, courseId, fileId)
    onOpenChange(false)
    onOpenChangeComplete(false)
  })
  useEffect(() => {
    if (open) show()
  }, [open])
  return null
}
