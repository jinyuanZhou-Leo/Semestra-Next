import { CircleAlert, FileText, RotateCw } from 'lucide-react'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/ui/empty'
import { Skeleton } from '@/ui/skeleton'

/**
 * A file that can't be shown, whatever kind it is (M07 §6.1): one state, saying what can be done.
 * A damaged file gets no "Try again" (it would fail the same way); a failed read does. Either way
 * the file can still be downloaded, when there are bytes to download.
 */
export function PreviewError({
  broken = false,
  onRetry,
  download,
}: {
  /** The file itself could not be read (not the network). */
  broken?: boolean
  onRetry?: () => void
  /** Where the file downloads from. */
  download?: string
}) {
  const retry = !broken && onRetry ? onRetry : null
  return (
    <Empty className="min-h-0">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <CircleAlert aria-hidden />
        </EmptyMedia>
        <EmptyTitle>{m.files_preview_failed()}</EmptyTitle>
        <EmptyDescription>
          {broken ? m.files_preview_broken_description() : m.files_preview_failed_description()}
        </EmptyDescription>
      </EmptyHeader>
      {retry || download ? (
        <EmptyContent className="flex-row justify-center">
          {retry ? (
            <Button onClick={retry}>
              <RotateCw aria-hidden />
              {m.common_retry()}
            </Button>
          ) : null}
          {download ? (
            <Button
              variant={retry ? 'outline' : 'default'}
              nativeButton={false}
              // oxlint-disable-next-line jsx-a11y/anchor-has-content -- the content arrives through `props`
              render={(props) => <a {...props} href={download} download />}
            >
              {m.files_download()}
            </Button>
          ) : null}
        </EmptyContent>
      ) : null}
    </Empty>
  )
}

/** A file with nothing in it. */
export function PreviewEmpty() {
  return (
    <Empty className="min-h-0">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <FileText aria-hidden />
        </EmptyMedia>
        <EmptyTitle>{m.files_preview_empty()}</EmptyTitle>
      </EmptyHeader>
    </Empty>
  )
}

/**
 * Text pages while they are read: the cards they will fill, in the column they will take, so the
 * text takes their place without moving (the same as a page further on that is still being read).
 */
export function PagesLoading() {
  return (
    <div aria-busy className="min-h-0 flex-1 overflow-hidden">
      <div className="mx-auto w-full max-w-3xl space-y-6 px-6 pt-6">
        {[0, 1].map((n) => (
          <div
            key={n}
            className="space-y-2 rounded-xl bg-background p-8 shadow-sm ring-1 ring-border"
          >
            <Skeleton className="h-3 w-12" />
            <div className="space-y-3 pt-1">
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-5/6" />
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-3/4" />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
