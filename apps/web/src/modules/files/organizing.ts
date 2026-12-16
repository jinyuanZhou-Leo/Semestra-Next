import type { JobOut, OrganizeState, PendingOrganize } from '@semestra/api-client'
import {
  filesOrganizationGetOptions,
  filesOrganizationGetQueryKey,
  filesOrganizationListOptions,
  filesOrganizationStartMutation,
} from '@semestra/api-client/react-query'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { toastError } from '@/lib/errors'
import { m } from '@/paraglide/messages'
import { courseFilesPath, type FilesLocation } from './location'

/** A course's files with the organizing dialog open (`useOrganizeOpen`). */
export function organizeLink(result: Record<string, unknown> | null | undefined) {
  if (typeof result?.program_id !== 'string' || typeof result.course_id !== 'string') return
  return courseFilesPath(result.program_id, result.course_id, { organize: true })
}

export type OrganizeStage = 'failed' | 'ready' | 'reading'

export const ENDED = new Set<JobOut['status']>(['failed', 'cancelled'])

/** Where one course's organizing stands: reading, failed (not yet seen), or waiting for review. */
export function organizeStage(item: PendingOrganize): OrganizeStage | null {
  if (item.job) return ENDED.has(item.job.status) ? 'failed' : 'reading'
  return (item.count ?? 0) > 0 ? 'ready' : null
}

export function organizeStageText(item: PendingOrganize) {
  const stage = organizeStage(item)
  if (stage === 'failed') return m.files_organize_state_failed()
  if (stage === 'ready') return m.files_organize_state_ready({ count: item.count ?? 0 })
  return m.files_organize_state_reading()
}

const ORDER: Record<OrganizeStage, number> = { failed: 0, ready: 1, reading: 2 }
const NONE: PendingOrganize[] = []

/** The Program's organizing that shows on the status line, what waits for the user first. */
export function useOrganizing(programId: string | undefined) {
  const list = useQuery({
    ...filesOrganizationListOptions({ path: { program_id: programId ?? '' } }),
    enabled: programId !== undefined,
  })
  return (list.data?.items ?? NONE)
    .filter((item) => organizeStage(item) !== null)
    .toSorted((a, b) => ORDER[organizeStage(a) ?? 'reading'] - ORDER[organizeStage(b) ?? 'reading'])
}

/**
 * The course's organizing (M07 §8), as the server keeps it: its job while it reads or when it
 * failed, then the plan until the user applies or discards it.
 */
export function useOrganizeState(courseId: string) {
  return useQuery(filesOrganizationGetOptions({ path: { course_id: courseId } }))
}

/** Starts (or starts again) the course's organizing; the job shows at once. */
export function useOrganizeStart(courseId: string) {
  const queryClient = useQueryClient()
  const start = useMutation({
    ...filesOrganizationStartMutation(),
    onError: toastError,
    onSuccess: (job) => {
      queryClient.setQueryData<OrganizeState>(
        filesOrganizationGetQueryKey({ path: { course_id: courseId } }),
        { job, plan: null },
      )
      void queryClient.invalidateQueries({ queryKey: [{ _id: 'coreJobList' }] })
    },
  })
  return {
    starting: start.isPending,
    start: () => start.mutate({ path: { course_id: courseId } }),
  }
}

/**
 * Whether the toolbar button opens what is there instead of starting: a reading, a failure not
 * yet seen, or a plan with files still to move. A plan with nothing left reads again.
 */
export function organizeWaits(state: OrganizeState | undefined) {
  return Boolean(state?.job || (state?.plan && state.plan.moves.length > 0))
}

/**
 * Whether the dialog is open: by the toolbar button, or by a link (`?organize=true`, the status
 * bar's way back), which leaves the URL once the dialog closes.
 */
export function useOrganizeOpen(location: FilesLocation) {
  const [open, setOpen] = useState(false)
  const opened = open || location.organize
  // Mounted once it first opens (its code loads on demand), then kept so it fades out when closed.
  const [shown, setShown] = useState(opened)
  if (opened && !shown) setShown(true)
  return {
    open: opened,
    shown: shown || opened,
    setOpen: (next: boolean) => {
      setOpen(next)
      if (!next && location.organize) location.go({ organize: false }, { replace: true })
    },
  }
}
