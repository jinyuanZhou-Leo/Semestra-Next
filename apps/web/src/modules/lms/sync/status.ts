import type { SyncStatus, SyncSummary } from '@semestra/api-client'
import { lmsSyncStatusOptions, lmsSyncSummaryOptions } from '@semestra/api-client/react-query'
import { useQuery } from '@tanstack/react-query'
import { useParams } from '@tanstack/react-router'
import { formatTimeAgo } from '@/lib/format'
import { m } from '@/paraglide/messages'
import { errorMessage } from '@/lib/errors'
import { useProviderName } from '../providers'

/** The id of the sync's status line, for `openStatusPanel`. */
export const SYNC_LINE = 'lms.sync'

/** The sync's lists, for its panel (and the phone's sheet): read when it opens. */
export function syncStatusOptions(programId: string | undefined) {
  return {
    ...lmsSyncStatusOptions({ path: { program_id: programId ?? '' } }),
    enabled: Boolean(programId),
  }
}

/** What the status line shows of the sync: read on every page, so counts only. */
export function syncSummaryOptions(programId: string | undefined) {
  return {
    ...lmsSyncSummaryOptions({ path: { program_id: programId ?? '' } }),
    enabled: Boolean(programId),
  }
}

/** The Program being viewed, from the route; none outside a Program. */
export function useProgramId(): string | undefined {
  return (useParams({ strict: false }) as { programId?: string }).programId
}

/** The Program's sync lists and the name of its platform; null while unbound or loading. */
export function useSync(programId: string | undefined): {
  status: SyncStatus | undefined
  provider: string | null
} {
  const status = useQuery(syncStatusOptions(programId)).data
  const provider = useProviderName(status?.provider)
  return { status, provider }
}

/** The Program's sync as the status line shows it, and the name of its platform. */
export function useSyncSummary(programId: string | undefined): {
  summary: SyncSummary | undefined
  provider: string | null
} {
  const summary = useQuery(syncSummaryOptions(programId)).data
  const provider = useProviderName(summary?.provider)
  return { summary, provider }
}

/**
 * Whether the Program's sync has a status line (and so a panel): bound, with something to sync
 * or something waiting for the user.
 */
export function hasSyncLine(summary: SyncSummary | undefined): summary is SyncSummary {
  return (
    summary !== undefined &&
    Boolean(summary.provider) &&
    (summary.courses > 0 || summary.waiting > 0)
  )
}

const JUST_NOW_MS = 60_000

/** "12 minutes ago", or "just now" in the first minute (not "now", which reads as a promise). */
export function syncedAgo(at: string, now: number): string {
  return now - new Date(at).getTime() < JUST_NOW_MS ? m.lms_sync_just_now() : formatTimeAgo(at, now)
}

/**
 * The line under the platform's name in the sync panel and the phone's sheet: the broken
 * connection's error, how far a sync the user asked for is, or when it last synced, "partly" when
 * some course's sync left something not updated (M09 表 5c).
 */
export function syncHeadline(status: SyncSummary, now: number, syncing: boolean): string {
  if (status.connection_error) return errorMessage({ error: { code: status.connection_error } })
  // How far a sync the user asked for is; the background's own shows no count.
  const round = syncing ? (status.round ?? null) : null
  if (round) return m.lms_sync_panel_progress({ done: round.done, total: round.total })
  if (syncing) return m.lms_sync_panel_syncing()
  if (!status.synced_at) return m.lms_sync_meta_waiting()
  const ago = syncedAgo(status.synced_at, now)
  return syncedPartly(status)
    ? m.lms_sync_panel_synced_partly({ ago })
    : m.lms_sync_panel_synced({ ago })
}

/** Whether the last sync left something not updated: a sync error or a part not read. */
export function syncedPartly(summary: SyncSummary): boolean {
  return summary.problem_courses.length > 0 || summary.stale_courses > 0
}
