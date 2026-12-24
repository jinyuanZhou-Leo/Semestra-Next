import { useLocation } from '@tanstack/react-router'
import { useState } from 'react'
import { previewOfWindow } from '../preview-window'
import { PreviewDialog } from './PreviewDialog'

const stay = () => undefined

/** The preview in a window of its own (`openPreviewWindow`). */
export function PreviewWindow({ itemId }: { itemId: string }) {
  const searchStr = useLocation({ select: (location) => location.searchStr })
  // The same object until it is opened again: a new one goes to its page.
  const [shown, setShown] = useState(() => ({
    searchStr,
    target: previewOfWindow(itemId, searchStr),
  }))
  if (shown.searchStr !== searchStr)
    setShown({ searchStr, target: previewOfWindow(itemId, searchStr) })
  return <PreviewDialog target={shown.target} open onOpenChange={stay} />
}
