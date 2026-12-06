import type { ProcessingFile, ProcessingList } from '@semestra/api-client'
import {
  filesProcessingListOptions,
  filesProcessingSummaryOptions,
} from '@semestra/api-client/react-query'
import { type QueryClient, useQuery } from '@tanstack/react-query'
import { CircleAlert, CircleCheck, CircleStop, Clock3, FileText } from 'lucide-react'
import { type StatusItem, preloadable } from '@/app/extensions'
import { endedLately, useDoneClock, useSeenFailures } from '@/app/host/status-lifecycle'
import { m } from '@/paraglide/messages'

const ProcessingPanel = preloadable<{ onClose: () => void }>(
  () => import('./components/ProcessingPanel'),
)

const ACTIVE = new Set(['pending', 'running'])

export const isActive = (file: ProcessingFile) => ACTIVE.has(file.job.status)

export function processingOptions() {
  return filesProcessingListOptions()
}

/**
 * What the line and its panel show: the files still to read; the files of the current round that
 * failed or were stopped, and earlier failures not seen yet; and the files of the round that were
 * read. Once nothing is left to do, the line says "done" for a while (`endedLately`).
 */
export function shownFiles(list: ProcessingList | undefined, seen: readonly string[]) {
  const files = list?.files ?? []
  const since = list?.since ? new Date(list.since).getTime() : null
  const inRound = (file: ProcessingFile) =>
    since !== null && new Date(file.job.created_at).getTime() >= since
  const active = files.filter(isActive)
  const failed = files.filter(
    (file) =>
      (file.job.status === 'failed' || file.job.status === 'cancelled') &&
      (inRound(file) || !seen.includes(file.job.id)),
  )
  const done = files.filter((file) => file.job.status === 'succeeded' && inRound(file))
  return { active, failed, done }
}

/**
 * The status line of reading files (M07 §3.1): every file being read, uploaded or synced, as
 * one line ("Processing files 3/12"); its panel lists each file with its state, and stops or
 * retries it. The bar under the line shows only while a file the user added is being read: a
 * sync's files are read quietly, with the spinner and the count. The line reads the summary,
 * which a sync refetches as each file starts and ends; the panel reads the files themselves.
 */
export function useProcessingLine(): StatusItem | null {
  const summary = useQuery(filesProcessingSummaryOptions()).data
  const seen = useSeenFailures()
  const lastEnd = summary?.last_end ? new Date(summary.last_end).getTime() : 0
  const now = useDoneClock([lastEnd])
  // The failures the panel lists (`shownFiles`).
  const failed = (summary?.failures ?? []).filter(
    (failure) => failure.in_round || !seen.includes(failure.job_id),
  )
  const line = {
    icon: FileText,
    label: m.files_processing_title(),
    Panel: ProcessingPanel,
    // The line reads the summary; the panel's files are fetched as the pointer reaches the line.
    prefetch: (queryClient: QueryClient) => queryClient.prefetchQuery(processingOptions()),
    // What the panel lists as failed or stopped is seen once it closes.
    failures: failed.map((failure) => failure.job_id),
  }
  const unseen = failed.filter((failure) => !seen.includes(failure.job_id))
  const unseenFailed = unseen.filter((failure) => failure.status === 'failed')
  if (summary && summary.active > 0) {
    const total = summary.active + summary.done
    return {
      ...line,
      rank: 'running',
      icon: summary.waiting ? Clock3 : FileText,
      spin: !summary.waiting,
      meta: `${summary.done}/${total}`,
      progress: summary.own_active ? (summary.done / total) * 100 : undefined,
      hint:
        unseenFailed.length > 0
          ? m.files_processing_hint_failed({ count: unseenFailed.length })
          : undefined,
    }
  }
  if (unseenFailed.length > 0) {
    return {
      ...line,
      rank: 'error',
      icon: CircleAlert,
      tone: 'error',
      meta: m.files_processing_meta_failed({ count: unseenFailed.length }),
    }
  }
  if (unseen.length > 0) {
    return {
      ...line,
      rank: 'attention',
      icon: CircleStop,
      meta: m.files_processing_meta_stopped({ count: unseen.length }),
    }
  }
  if (summary && summary.succeeded > 0 && endedLately(lastEnd, now)) {
    return {
      ...line,
      rank: 'running',
      icon: CircleCheck,
      tone: 'success',
      meta: m.files_processing_meta_done(),
    }
  }
  return null
}
