import {
  type DuplicateFile,
  type UploadResult,
  filesItemCheckDuplicates,
} from '@semestra/api-client'
import { type QueryClient, useQueryClient } from '@tanstack/react-query'
import { CircleAlert, CircleCheck, RotateCw, X } from 'lucide-react'
import { type ReactNode, useRef, useState } from 'react'
import { toast } from 'sonner'
import { postWithProgress } from '@/app/api'
import { markUpToDate, ownRequest } from '@/app/own-requests'
import { useDialogTarget } from '@/lib/dialog-target'
import { errorMessage } from '@/lib/errors'
import { formatBytes } from '@/lib/format'
import { randomId } from '@/lib/random-id'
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
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import {
  courseFilesOptions,
  filesOfCourse,
  invalidateFiles,
  putUploaded,
  useFilesUsage,
} from '../queries'
import { planUpload, sha256Hex } from '../upload'

type Sent = { courseId: string; file: DuplicateFile }

type Asked = {
  all: Job[]
  dupes: Job[]
  into: UploadTarget
}

type Row = {
  key: string
  name: string
  // `checking`: waiting for the duplicate check (and its question).
  status: 'checking' | 'queued' | 'uploading' | 'done' | 'failed'
  size: number
  // Bytes sent so far, for the panel's progress bar.
  loaded: number
  error?: string
}

/** Where an upload goes: a course folder (null for the top). */
type UploadTarget = {
  courseId: string
  folderId: string | null
}

/** One file to upload, with its panel row and what the duplicate check knows of it. */
type Job = { key: string; file: File; entry: DuplicateFile; target: UploadTarget }

/** Uploads at once: a few overlap the waits on the server; more only split the bandwidth. */
const PARALLEL_UPLOADS = 3

/**
 * Uploading into course folders (M07 §6.1): the quota and size checks, the "already exists"
 * question, then one file per request so each row shows its own state. Render `panel` and
 * `dialog` once; call `start(files, target)` from the button or a drop zone.
 */
export type Uploads = {
  start: (files: readonly File[], target: UploadTarget) => void
  panel: ReactNode
  dialog: ReactNode
}

/**
 * Sizes of the course's files whose bytes are known (`sha256`): a picked file of another size
 * cannot be one of them under another name, so it needs no hash (`same_file` is the same bytes,
 * or the same name and size). Null while the course's list is not loaded: everything is hashed.
 */
function hashedSizes(queryClient: QueryClient, courseId: string): Set<number> | null {
  const list = queryClient.getQueryData(courseFilesOptions(courseId).queryKey)
  if (!list) return null
  return new Set(
    list.items.flatMap((item) =>
      item.kind === 'file' && item.sha256 && item.size_bytes !== null ? [item.size_bytes] : [],
    ),
  )
}

export function useUploads(): Uploads {
  const queryClient = useQueryClient()
  const usage = useFilesUsage().data
  const [rows, setRows] = useState<Row[]>([])
  const duplicates = useDialogTarget<Asked>()
  // Files picked and not yet in the course's list (being checked, waiting for the question
  // below, or uploading): the duplicate check counts them too, so the same file picked again
  // meanwhile is asked about.
  const sending = useRef(new Map<File, Sent>())
  // Batches waiting for the "already exists" question, one shown at a time, in order.
  const asking = useRef<Asked[]>([])
  // Files waiting for an upload slot, and how many are uploading now.
  const queue = useRef<Job[]>([])
  const running = useRef(0)
  // Courses uploaded into since the uploads last all ended: refetched once then.
  const touched = useRef(new Set<string>())
  // Failed uploads, by row, to try again.
  const failed = useRef(new Map<string, Job>())

  const patch = (key: string, change: Partial<Row>) =>
    setRows((current) => current.map((r) => (r.key === key ? { ...r, ...change } : r)))

  const upload = async (job: Job) => {
    const { key, file, target } = job
    patch(key, { status: 'uploading', loaded: 0, error: undefined })
    const form = new FormData()
    form.append('files', file)
    if (target.folderId) form.append('folder_id', target.folderId)
    const { id } = ownRequest()
    await postWithProgress<UploadResult>(`/courses/${target.courseId}/files`, form, {
      requestId: id,
      onProgress: (loaded) => patch(key, { loaded }),
    })
      .then((result) => {
        // The file shows in the list as soon as it is in; the rest (storage used, searches)
        // is fetched once when the uploads end, so its own event fetches nothing (M00 §4.7):
        // twenty files are one fetch of each, not twenty.
        putUploaded(queryClient, target.courseId, result.items)
        markUpToDate(queryClient, id, filesOfCourse(target.courseId))
        patch(key, { status: 'done', loaded: file.size })
      })
      .catch((error: unknown) => {
        failed.current.set(key, job)
        patch(key, { status: 'failed', loaded: file.size, error: errorMessage(error) })
      })
    sending.current.delete(file)
  }

  // Starts queued uploads while there is a free slot; when the last one ends, what the answers
  // did not have is fetched once, not waited for.
  const pump = () => {
    while (running.current < PARALLEL_UPLOADS) {
      const job = queue.current.shift()
      if (!job) break
      running.current += 1
      void upload(job).then(() => {
        running.current -= 1
        pump()
        if (running.current > 0 || queue.current.length > 0) return
        for (const courseId of touched.current) void invalidateFiles(queryClient, courseId)
        touched.current.clear()
      })
    }
  }

  // The jobs are in `sending` from the check on (`check`).
  const send = (jobs: readonly Job[]) => {
    for (const job of jobs) {
      touched.current.add(job.target.courseId)
      patch(job.key, { status: 'queued' })
    }
    queue.current.push(...jobs)
    pump()
  }

  // Checked again: the failed attempt may have been stored before it failed (the answer lost),
  // and then the file is already there.
  const retry = (key: string) => {
    const job = failed.current.get(key)
    if (!job) return
    failed.current.delete(key)
    patch(key, { status: 'checking', loaded: 0, error: undefined })
    check([job], job.target)
  }

  const start = (files: readonly File[], target: UploadTarget) => {
    if (files.length === 0) return
    const plan = planUpload(files, usage)
    for (const file of plan.tooLarge) {
      toast.error(
        m.common_file_too_large({
          name: file.name,
          max: formatBytes(usage?.max_upload_bytes ?? 0),
        }),
      )
    }
    if (!plan.room) {
      toast.error(m.files_upload_no_room({ remaining: formatBytes(plan.remaining ?? 0) }))
      return
    }
    if (plan.accepted.length === 0) return
    const batch: Job[] = plan.accepted.map((file) => ({
      key: randomId(),
      file,
      entry: { name: file.name, size: file.size, sha256: null, folder_id: target.folderId },
      target,
    }))
    // The rows show at once, while the check runs.
    const added: Row[] = batch.map(({ key, file }) => ({
      key,
      name: file.name,
      size: file.size,
      status: 'checking',
      loaded: 0,
    }))
    setRows((current) => [...current.filter((r) => r.status !== 'done'), ...added])
    check(batch, target)
  }

  /** The duplicate check for a batch (new, or a failed file tried again), then its upload. */
  const check = (batch: readonly Job[], target: UploadTarget) => {
    // What was picked before this batch, still on its way: compared with, like the course's files.
    const earlier = [...sending.current].filter(([, s]) => s.courseId === target.courseId)
    for (const { file, entry } of batch) {
      sending.current.set(file, { courseId: target.courseId, file: entry })
    }
    // Hashes only what could match by its bytes alone: a file the size of one already there or
    // on its way (and that one, if it has no hash yet). One file at a time, so only one is read
    // into memory. The course's list may be a kept or stale copy: the hash it skips is only
    // the bytes rule; the same name and size is still caught on the server.
    const sizes = hashedSizes(queryClient, target.courseId)
    const earlierSizes = new Set(earlier.map(([file]) => file.size))
    const toHash = batch
      .filter(({ file }) => sizes === null || sizes.has(file.size) || earlierSizes.has(file.size))
      .map(({ file, entry }) => ({ file, entry }))
    const batchSizes = new Set(batch.map(({ file }) => file.size))
    for (const [file, sent] of earlier) {
      if (sent.file.sha256 === null && batchSizes.has(file.size)) {
        toHash.push({ file, entry: sent.file })
      }
    }
    const hashing = async () => {
      for (const { file, entry } of toHash) {
        if (entry.sha256 === null) entry.sha256 = await sha256Hex(file)
      }
    }
    // Which look already there is the server's rule (M07 `items.check_duplicates`).
    void hashing()
      .then(async () => {
        const { data } = await filesItemCheckDuplicates({
          path: { course_id: target.courseId },
          body: {
            files: batch.map((job) => job.entry),
            pending: earlier.map(([, s]) => s.file),
          },
          throwOnError: true,
        })
        if (data.duplicates.length === 0) return send(batch)
        const dupes = new Set(data.duplicates)
        ask({ all: [...batch], dupes: batch.filter((_, i) => dupes.has(i)), into: target })
      })
      .catch(() => send(batch))
  }

  const ask = (batch: Asked) => {
    asking.current.push(batch)
    if (asking.current.length === 1) duplicates.show(batch)
  }
  // The question about the first waiting batch was answered: send what it says, then ask about
  // the next one, if any.
  const answer = (uploadDuplicates: boolean) => {
    const [asked, ...rest] = asking.current
    if (!asked) return
    asking.current = rest
    const skipped = uploadDuplicates ? [] : asked.dupes
    for (const job of skipped) sending.current.delete(job.file)
    const gone = new Set(skipped.map((job) => job.key))
    if (gone.size > 0) setRows((current) => current.filter((r) => !gone.has(r.key)))
    const jobs = asked.all.filter((job) => !gone.has(job.key))
    if (rest[0]) duplicates.show(rest[0])
    else duplicates.close()
    if (jobs.length) send(jobs)
  }

  const active = rows.some(
    (r) => r.status === 'checking' || r.status === 'queued' || r.status === 'uploading',
  )
  const finished = rows.filter((r) => r.status === 'done' || r.status === 'failed').length
  const totalBytes = rows.reduce((sum, r) => sum + r.size, 0)
  const sentBytes = rows.reduce((sum, r) => sum + Math.min(r.loaded, r.size), 0)

  const panel =
    rows.length > 0 ? (
      <section
        aria-label={m.files_uploads()}
        className="fixed right-4 bottom-4 z-40 w-80 rounded-2xl border bg-popover p-3 text-popover-foreground shadow-lg"
      >
        <div className="mb-2 flex h-7 items-center justify-between gap-2">
          <h2 className="text-sm font-medium">
            {active
              ? m.files_uploading_count({ done: finished, total: rows.length })
              : m.files_uploads_finished()}
          </h2>
          {active ? null : (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={m.common_close()}
                    onClick={() => {
                      setRows([])
                      failed.current.clear()
                    }}
                  />
                }
              >
                <X aria-hidden />
              </TooltipTrigger>
              <TooltipContent>{m.common_close()}</TooltipContent>
            </Tooltip>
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
                    <Tooltip key="retry">
                      <TooltipTrigger
                        render={
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label={m.common_retry()}
                            onClick={() => retry(row.key)}
                          />
                        }
                      >
                        <RotateCw aria-hidden />
                      </TooltipTrigger>
                      <TooltipContent>{m.common_retry()}</TooltipContent>
                    </Tooltip>,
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
    ) : null

  // Closing the question any way but "Upload anyway" skips the duplicates and keeps the rest.
  const skipDuplicates = () => {
    if (duplicates.open) answer(false)
  }
  const dialog = (
    <AlertDialog
      open={duplicates.open}
      onOpenChange={(open) => !open && skipDuplicates()}
      onOpenChangeComplete={duplicates.props.onOpenChangeComplete}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{m.files_duplicate_title()}</AlertDialogTitle>
          <AlertDialogDescription>
            {m.files_duplicate_description({
              names: (duplicates.target?.dupes ?? []).map((job) => job.file.name).join(', '),
            })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{m.files_duplicate_skip()}</AlertDialogCancel>
          <AlertDialogAction onClick={() => answer(true)}>
            {m.files_duplicate_upload_anyway()}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )

  return { start, panel, dialog }
}
