import type { ItemOut } from '@semestra/api-client'
import { FileClock } from 'lucide-react'
import { CardSkeleton } from '@/app/board/CardSkeleton'
import { CARD_LIST, CARD_META, CARD_ROW } from '@/app/board/card-ui'
import { Item, ItemGroup } from '@/ui/item'
import { type CardProps, preload } from '@/app/extensions'
import { useDialogTarget } from '@/lib/dialog-target'
import { formatStamp } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useNow } from '@/hooks/use-now'
import { m } from '@/paraglide/messages'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/ui/empty'
import { useExternalLink } from '@/components/ExternalLink'
import { PreviewDialog, type PreviewTarget } from '../preview'
import { useCourseFiles } from '../queries'
import { FileIcon } from '../components/FileIcon'
import { OnDemand } from '@/components/OnDemand'

const LIMIT = 5

/** The course's most recently added files (M07 §6.3). */
export default function RecentCard({ scope }: CardProps) {
  const courseId = scope.kind === 'course' ? scope.courseId : ''
  const list = useCourseFiles(courseId)
  const preview = useDialogTarget<PreviewTarget>()
  const link = useExternalLink()
  const now = useNow()

  if (!list.data) return <CardSkeleton />
  const recent = list.data.items
    .toSorted((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, LIMIT)
  if (recent.length === 0) {
    return (
      <Empty className="border-0 p-0">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FileClock aria-hidden />
          </EmptyMedia>
          <EmptyTitle>{m.files_recent_empty()}</EmptyTitle>
        </EmptyHeader>
      </Empty>
    )
  }
  const open = (item: ItemOut) => {
    if (item.kind === 'link' && item.url) link.open(item.url)
    else preview.show({ itemId: item.id })
  }
  return (
    <>
      <ItemGroup
        className={cn(CARD_LIST, 'w-auto gap-0')}
        onPointerEnter={() => void preload(PreviewDialog)}
        onFocus={() => void preload(PreviewDialog)}
      >
        {recent.map((item) => (
          <Item
            key={item.id}
            className={CARD_ROW}
            // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the children label it
            render={<button type="button" onClick={() => open(item)} />}
          >
            <FileIcon item={item} aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">{item.display_name}</span>
            <span className={CARD_META}>{formatStamp(item.created_at, now)}</span>
          </Item>
        ))}
      </ItemGroup>
      {link.dialog}
      {preview.target ? (
        <OnDemand open={preview.open} onFailed={preview.close}>
          <PreviewDialog target={preview.target} {...preview.props} />
        </OnDemand>
      ) : null}
    </>
  )
}
