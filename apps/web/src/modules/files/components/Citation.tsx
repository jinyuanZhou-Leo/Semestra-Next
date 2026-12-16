import { FileText } from 'lucide-react'
import { Suspense } from 'react'
import { preload } from '@/app/extensions'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { useCitationOpen } from '../citation-open'
import { useFileItem } from '../queries'
import { PreviewDialog } from '../preview'
import { unitOf, unitRange } from '../viewer'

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
  const prepare = () => void preload(PreviewDialog)
  return (
    <>
      <Button
        variant="secondary"
        size="xs"
        className="max-w-64 align-baseline"
        disabled={item.isError}
        onClick={open}
        onPointerEnter={prepare}
        onFocus={prepare}
      >
        <FileText aria-hidden />
        <span className="truncate">{name}</span>
        <span className="text-muted-foreground tabular-nums">
          {/* "p. 3", or the file's own unit ("slide 3", "part 3") once the file is known. */}
          {unitRange(item.data ? unitOf(item.data) : 'page', parsed.from, parsed.to)}
        </span>
      </Button>
      {inPlace || !preview.target ? null : (
        <Suspense fallback={null}>
          <PreviewDialog target={preview.target} {...preview.props} />
        </Suspense>
      )}
    </>
  )
}
