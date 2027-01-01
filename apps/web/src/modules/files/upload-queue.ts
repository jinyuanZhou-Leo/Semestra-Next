import {
  type FilesUsageGet,
  type UploadResult,
  filesItemCheckDuplicates,
} from '@semestra/api-client'
import type { QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { postWithProgress } from '@/app/api'
import { markUpToDate, ownRequest } from '@/app/own-requests'
import { errorMessage } from '@/lib/errors'
import { formatBytes } from '@/lib/format'
import { randomId } from '@/lib/random-id'
import { m } from '@/paraglide/messages'
import { courseFilesOptions, filesOfCourse, invalidateFiles, putUploaded } from './queries'
import { planUpload, sha256Hex } from './upload'
import {
  type AskedUploads,
  type UploadJob,
  type UploadRow,
  type UploadTarget,
  uploads,
} from './uploads'

// Uploading into course folders (M07 §6.1): the quota and size checks, the "already exists"
// question, then one file per request so each row shows its own state.

/** Uploads at once: a few overlap the waits on the server; more only split the bandwidth. */
const PARALLEL_UPLOADS = 3

// Files picked and not yet in the course's list (being checked, waiting for the question, or
// uploading): the duplicate check counts them too, so the same file picked again meanwhile is
// asked about.
const sending = new Set<UploadJob>()
// Files waiting for an upload slot, and how many are uploading now.
const queue: UploadJob[] = []
let running = 0
// Courses uploaded into since the uploads last all ended: refetched once then.
const touched = new Set<string>()
// Failed uploads, by row, to try again.
const failed = new Map<string, UploadJob>()
// How many files pages are open.
let pages = 0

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

const setRows = (change: (rows: readonly UploadRow[]) => readonly UploadRow[]) =>
  uploads.set({ rows: change(uploads.get().rows) })

const patch = (key: string, change: Partial<UploadRow>) =>
  setRows((rows) => rows.map((row) => (row.key === key ? { ...row, ...change } : row)))

// Signing out drops the rows, and what is still to be sent with them.
const listed = (job: UploadJob) => uploads.get().rows.some((row) => row.key === job.key)

const upload = async (queryClient: QueryClient, job: UploadJob) => {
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
      failed.set(key, job)
      patch(key, { status: 'failed', loaded: file.size, error: errorMessage(error) })
    })
  sending.delete(job)
}

// Starts queued uploads while there is a free slot; when the last one ends, what the answers
// did not have is fetched once, not waited for.
const pump = (queryClient: QueryClient) => {
  while (running < PARALLEL_UPLOADS) {
    const job = queue.shift()
    if (!job) break
    if (!listed(job)) {
      sending.delete(job)
      continue
    }
    running += 1
    void upload(queryClient, job).then(() => {
      running -= 1
      pump(queryClient)
      if (running > 0 || queue.length > 0) return
      for (const courseId of touched) invalidateFiles(queryClient, courseId)
      touched.clear()
      tidy()
    })
  }
}

// The jobs are in `sending` from the check on (`check`).
const send = (queryClient: QueryClient, jobs: readonly UploadJob[]) => {
  for (const job of jobs) {
    touched.add(job.target.courseId)
    patch(job.key, { status: 'queued' })
  }
  queue.push(...jobs)
  pump(queryClient)
}

/**
 * Checked again: the failed attempt may have been stored before it failed (the answer lost),
 * and then the file is already there.
 */
export function retryUpload(queryClient: QueryClient, key: string) {
  const job = failed.get(key)
  if (!job) return
  failed.delete(key)
  patch(key, { status: 'checking', loaded: 0, error: undefined })
  check(queryClient, [job], job.target)
}

/** Uploads picked or dropped files; `usage` is the account's storage, once it is known. */
export function startUploads(
  queryClient: QueryClient,
  files: readonly File[],
  target: UploadTarget,
  usage: FilesUsageGet | undefined,
) {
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
  const batch: UploadJob[] = plan.accepted.map((file) => ({
    key: randomId(),
    file,
    entry: { name: file.name, size: file.size, sha256: null, folder_id: target.folderId },
    target,
  }))
  // The rows show at once, while the check runs.
  const added: UploadRow[] = batch.map(({ key, file }) => ({
    key,
    name: file.name,
    size: file.size,
    status: 'checking',
    loaded: 0,
  }))
  setRows((current) => [...current.filter((r) => r.status !== 'done'), ...added])
  check(queryClient, batch, target)
}

/** The duplicate check for a batch (new, or a failed file tried again), then its upload. */
const check = (queryClient: QueryClient, batch: readonly UploadJob[], target: UploadTarget) => {
  // What was picked before this batch, still on its way: compared with, like the course's files.
  const earlier = [...sending].filter((job) => job.target.courseId === target.courseId)
  for (const job of batch) sending.add(job)
  // Hashes only what could match by its bytes alone: a file the size of one already there or
  // on its way (and that one, if it has no hash yet). One file at a time, so only one is read
  // into memory. The course's list may be a kept or stale copy: the hash it skips is only
  // the bytes rule; the same name and size is still caught on the server.
  const sizes = hashedSizes(queryClient, target.courseId)
  const earlierSizes = new Set(earlier.map(({ file }) => file.size))
  const toHash = batch.filter(
    ({ file }) => sizes === null || sizes.has(file.size) || earlierSizes.has(file.size),
  )
  const batchSizes = new Set(batch.map(({ file }) => file.size))
  for (const job of earlier) {
    if (job.entry.sha256 === null && batchSizes.has(job.file.size)) toHash.push(job)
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
          pending: earlier.map((job) => job.entry),
        },
        throwOnError: true,
      })
      if (data.duplicates.length === 0) return send(queryClient, batch)
      const dupes = new Set(data.duplicates)
      ask({ all: batch, dupes: batch.filter((_, i) => dupes.has(i)) })
    })
    .catch(() => send(queryClient, batch))
}

const ask = (batch: AskedUploads) => {
  if (batch.all.some(listed)) uploads.set({ asking: [...uploads.get().asking, batch] })
}

/**
 * The question about the first waiting batch was answered: sends what it says; the next one, if
 * any, is then asked about.
 */
export function answerDuplicates(queryClient: QueryClient, uploadDuplicates: boolean) {
  const [asked, ...rest] = uploads.get().asking
  if (!asked) return
  uploads.set({ asking: rest })
  const skipped = uploadDuplicates ? [] : asked.dupes
  for (const job of skipped) sending.delete(job)
  const gone = new Set(skipped.map((job) => job.key))
  if (gone.size > 0) setRows((rows) => rows.filter((row) => !gone.has(row.key)))
  send(
    queryClient,
    asked.all.filter((job) => !gone.has(job.key)),
  )
}

/** Closes the panel: nothing in it is still to be sent. */
export function closeUploads() {
  failed.clear()
  setRows(() => [])
}

/** Uploads that all went through need no closing where the student cannot see the files. */
const tidy = () => {
  const { rows } = uploads.get()
  if (pages === 0 && rows.length > 0 && rows.every((row) => row.status === 'done')) closeUploads()
}

/** A files page is open; returns how to say that it was left. */
export function filesPageOpened(): () => void {
  pages += 1
  return () => {
    pages -= 1
    tidy()
  }
}
