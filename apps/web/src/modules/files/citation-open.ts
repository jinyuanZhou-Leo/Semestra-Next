import { useDialogTarget } from '@/lib/dialog-target'
import { parseCitation } from './components/citation-id'
import type { PreviewTarget } from './components/PreviewDialog'
import { usePreviewHere } from './preview-here'

/**
 * What a source chip of a file does when pressed (M07 §6.4): inside the preview of that same file
 * it turns that preview to the cited page; anywhere else it opens a preview there, which the
 * caller renders from `preview`. `open` is null for a source that is not a file page.
 */
export function useCitationOpen(id: string, terms?: readonly string[]) {
  const parsed = parseCitation(id)
  const here = usePreviewHere()
  const preview = useDialogTarget<PreviewTarget>()
  const inPlace = parsed !== null && here?.itemId === parsed.itemId
  const open = parsed
    ? () =>
        inPlace
          ? here.open(parsed.from, terms)
          : preview.show({ itemId: parsed.itemId, page: parsed.from, terms })
    : null
  return { parsed, open, inPlace, preview }
}
