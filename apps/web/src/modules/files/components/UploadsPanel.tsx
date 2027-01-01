import { useQueryClient } from '@tanstack/react-query'
import { CircleAlert, CircleCheck, RotateCw, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { preload } from '@/app/extensions'
import { desktopApp } from '@/lib/desktop'
import { formatBytes } from '@/lib/format'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/ui/alert-dialog'
import { Button } from '@/ui/button'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/ui/item'
import { Progress } from '@/ui/progress'
import { Spinner } from '@/ui/spinner'
import * as onDemand from '../on-demand'
import { useFilesUsage } from '../queries'
import {
  answerDuplicates,
  closeUploads,
  filesPageOpened,
  retryUpload,
  startUploads,
} from '../upload-queue'
import { type UploadTarget, uploading, useUploads } from '../uploads'

/**
 * For a files page: uploads files into a course's folder. They go on, and their panel and
 * questions stay up, when the page is left (`UploadsHost`).
 */
export function useStartUploads() {
  const queryClient = useQueryClient()
  const usage = useFilesUsage().data
  useEffect(() => {
    // Ready to show a dropped file at once.
    void preload(onDemand.UploadsPanel)
    return filesPageOpened()
  }, [])
  return (files: readonly File[], target: UploadTarget) =>
    startUploads(queryClient, files, target, usage)
}

/** The files being uploaded, and the question about those already there (M07 §6.1). */
export function UploadsPanel() {
  const { rows } = useUploads()
  const active = uploading(rows)
  // Closing the tab would drop them. The desktop app has no such question: there, asking would
  // only keep the window from closing.
  useEffect(() => {
    if (!active || desktopApp()) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [active])
  return (
    <>
      {rows.length > 0 ? <Panel /> : null}
      <DuplicatesDialog />
    </>
  )
}

function Panel() {
  const queryClient = useQueryClient()
  const { rows } = useUploads()
  const active = uploading(rows)
  const finished = rows.filter((r) => r.status === 'done' || r.status === 'failed').length
  const totalBytes = rows.reduce((sum, r) => sum + r.size, 0)
  const sentBytes = rows.reduce((sum, r) => sum + Math.min(r.loaded, r.size), 0)
  return (
    <section
      aria-label={m.files_uploads()}
      // In the corner of the content: beside the assistant's panel and above the input of its page,
      // not over them. A browser without anchors keeps it in the window's corner.
      className="fixed right-4 bottom-4 z-40 w-80 supports-[right:anchor(right)]:right-[calc(anchor(--page-content_right,0px)+1rem)] supports-[right:anchor(right)]:bottom-[calc(anchor(--page-input_top,0px)+1rem)] rounded-2xl border bg-popover p-3 text-popover-foreground shadow-lg"
    >
      <div className="mb-2 flex h-7 items-center justify-between gap-2">
        <h2 className="text-sm font-medium">
          {active
            ? m.files_uploading_count({ done: finished, total: rows.length })
            : rows.some((r) => r.status === 'failed')
              ? m.files_upload_failed()
              : m.files_uploads_finished()}
        </h2>
        {active ? null : (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={m.common_close()}
            onClick={closeUploads}
          >
            <X aria-hidden />
          </Button>
        )}
      </div>
      <Progress
        value={totalBytes > 0 ? (sentBytes / totalBytes) * 100 : (finished / rows.length) * 100}
        aria-label={m.files_uploads()}
        className="mb-2 [&_[data-slot=progress-track]]:h-1"
      />
      <ItemGroup className="max-h-56 overflow-y-auto">
        {rows.map((row) => (
          <Item key={row.key} size="sm" className="px-1 py-1.5">
            <ItemContent className="min-w-0">
              <ItemTitle className="w-full truncate font-normal">{row.name}</ItemTitle>
              <ItemDescription className={cn('truncate', row.error && 'text-destructive')}>
                {row.error ?? formatBytes(row.size)}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              {row.status === 'uploading' ? (
                <Spinner />
              ) : row.status === 'done' ? (
                <CircleCheck aria-label={m.files_upload_done()} className="size-4 text-success" />
              ) : row.status === 'failed' ? (
                [
                  <Button
                    key="retry"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={m.common_retry()}
                    onClick={() => retryUpload(queryClient, row.key)}
                  >
                    <RotateCw aria-hidden />
                  </Button>,
                  <CircleAlert
                    key="failed"
                    aria-label={m.files_upload_failed()}
                    className="size-4 text-destructive"
                  />,
                ]
              ) : (
                // Checking for duplicates, or waiting for a free slot.
                <Spinner className="opacity-40" />
              )}
            </ItemActions>
          </Item>
        ))}
      </ItemGroup>
    </section>
  )
}

function DuplicatesDialog() {
  const queryClient = useQueryClient()
  const asked = useUploads().asking[0] ?? null
  // Kept while the dialog fades out.
  const [shown, setShown] = useState(asked)
  if (asked && asked !== shown) setShown(asked)
  return (
    <AlertDialog
      open={asked !== null}
      // Closed any way but "Upload anyway": the duplicates are skipped and the rest is kept.
      onOpenChange={(open) => {
        if (!open) answerDuplicates(queryClient, false)
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{m.files_duplicate_title()}</AlertDialogTitle>
          <AlertDialogDescription>
            {m.files_duplicate_description({
              names: (shown?.dupes ?? []).map((job) => job.file.name).join(', '),
            })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{m.files_duplicate_skip()}</AlertDialogCancel>
          <AlertDialogAction onClick={() => answerDuplicates(queryClient, true)}>
            {m.files_duplicate_upload_anyway()}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
