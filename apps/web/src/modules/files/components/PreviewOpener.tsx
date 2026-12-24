import { useParams } from '@tanstack/react-router'
import { type ReactNode, useEffect, useEffectEvent } from 'react'
import type { PreviewTarget } from '../preview'
import { openPreviewWindow } from '../preview-window'

/**
 * The preview dialog's place in the desktop app: what opens it opens the file's window, and nothing
 * is shown here.
 */
export function PreviewDialog({
  target,
  open,
  onOpenChange,
  onOpenChangeComplete,
}: {
  target: PreviewTarget | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onOpenChangeComplete?: (open: boolean) => void
}): ReactNode {
  const { programId } = useParams({ strict: false }) as { programId?: string }
  const show = useEffectEvent(() => {
    if (target) openPreviewWindow(target, programId)
    onOpenChange(false)
    onOpenChangeComplete?.(false)
  })
  useEffect(() => {
    if (open) show()
  }, [open])
  return null
}
