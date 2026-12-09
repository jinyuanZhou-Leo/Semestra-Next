import { FileText } from 'lucide-react'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { useCitationOpen } from '../citation-open'
import { useFileItem } from '../queries'
import { type Unit, unitOf, unitRange } from '../viewer'
import { PreviewDialog } from './PreviewDialog'

/** "p. 3", or the file's own unit ("slide 3", "part 3") once the file is known. */
export function pageRangeLabel(from: number, to: number, unit: Unit = 'page') {
  return unitRange(unit, from, to)
}

/**
 * A source chip, `<Citation id="item:p3-4" />` (M07 §6.4): the file name and pages; opens the
 * preview at that page. Used by the assistant (M12) and import reviews (M08). Inside the preview
 * of the same file (Sem beside it), it turns to that page there.
 */
export function Citation({ id, terms }: { id: string; terms?: readonly string[] }) {
  const { parsed, open, inPlace, preview } = useCitationOpen(id, terms)
  const item = useFileItem(parsed?.itemId)
  if (!parsed || !open) return null
  const name = item.data?.display_name ?? (item.isError ? m.files_citation_missing() : '…')
  return (
    <>
      <Button
        variant="secondary"
        size="xs"
        className="max-w-64 align-baseline"
        disabled={item.isError}
        onClick={open}
      >
        <FileText aria-hidden />
        <span className="truncate">{name}</span>
        <span className="text-muted-foreground tabular-nums">
          {pageRangeLabel(parsed.from, parsed.to, item.data ? unitOf(item.data) : 'page')}
        </span>
      </Button>
      {inPlace ? null : <PreviewDialog target={preview.target} {...preview.props} />}
    </>
  )
}
