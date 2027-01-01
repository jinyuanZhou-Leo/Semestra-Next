import type { JobOut, JobPage } from '@semestra/api-client'
import type { Query, QueryClient } from '@tanstack/react-query'
import { operationIdOf } from '@/app/api'
import type { QueryKeyPrefix, QueryMatch, RealtimeContribution } from '@/app/extensions'
import { omitKey } from '@/lib/omit'

/**
 * What the host's own data does on SSE events (`app/realtime.ts`): background jobs (the status
 * bar, `useJob`) and boards, page tabs and card settings (M10 layouts).
 */

const JOB_PROGRESS = 'core.job.progress'

type JobProgressEvent = Pick<
  JobOut,
  'kind' | 'status' | 'progress' | 'step' | 'step_current' | 'step_total' | 'finished_at'
> & {
  job_id: string
  /** Whether `core.job.list` shows the job (`@job_handler(listed=…)`). */
  listed?: boolean
}

type KeyHead = { path?: { job_id?: unknown } }

function keyHead(query: Query): KeyHead {
  return (query.queryKey[0] as KeyHead | undefined) ?? {}
}

const isList = (query: Query) => operationIdOf(query.queryKey) === 'coreJobList'

const isJob = (id: string) => (query: Query) =>
  operationIdOf(query.queryKey) === 'coreJobGet' && keyHead(query).path?.job_id === id

const FINISHED = new Set(['succeeded', 'failed', 'cancelled'])

/**
 * What a progress event cannot say refetches: the result of a job that ended, a new status, a
 * listed job the cached lists do not have yet. A job that is not listed only ever updates its
 * own query, however many times it reports progress.
 */
function jobTargets(
  data: Readonly<Record<string, unknown>>,
  queryClient: QueryClient,
): (QueryKeyPrefix | QueryMatch)[] {
  const event = data as JobProgressEvent
  const changed = (job: JobOut | undefined) =>
    job !== undefined && (FINISHED.has(event.status) || job.status !== event.status)
  let inList = false
  let listChanged = false
  for (const [, page] of queryClient.getQueriesData<JobPage>({ predicate: isList })) {
    const job = page?.items.find((j) => j.id === event.job_id)
    inList ||= job !== undefined
    listChanged ||= changed(job)
  }
  const targets: (QueryKeyPrefix | QueryMatch)[] = []
  if (listChanged || (event.listed !== false && !inList)) targets.push('coreJobList')
  const own = queryClient.getQueriesData<JobOut>({ predicate: isJob(event.job_id) })
  if (own.some(([, job]) => changed(job)))
    targets.push({ _id: 'coreJobGet', path: { job_id: event.job_id } })
  return targets
}

/** The event's progress, written into every cached copy of the job: a bar moves with no request. */
function patchJob(data: Readonly<Record<string, unknown>>, queryClient: QueryClient) {
  const id = (data as JobProgressEvent).job_id
  const fields = omitKey(omitKey(data, 'job_id'), 'listed') as Partial<JobOut>
  const patch = (job: JobOut): JobOut => (job.id === id ? { ...job, ...fields } : job)
  // Only lists that show the job: one it is not in is left untouched (`undefined`, M00 §4.7).
  queryClient.setQueriesData<JobPage>({ predicate: isList }, (page) =>
    page?.items.some((job) => job.id === id)
      ? { ...page, items: page.items.map(patch) }
      : undefined,
  )
  queryClient.setQueriesData<JobOut>({ predicate: isJob(id) }, (job) => job && patch(job))
}

const LAYOUTS: RealtimeContribution = {
  id: 'layouts',
  realtimeInvalidations: {
    'layouts.board.updated': ['layoutsBoardGet'],
    'layouts.card.deleted': [
      'layoutsBoardGet',
      // Whatever follows the card by its id (the pomodoro's status line) finds it gone.
      (data) => ({
        _id: 'layoutsCardGetSettings',
        path: { instance_id: String(data.instance_id) },
      }),
    ],
    'layouts.card.settings_updated': ['layoutsBoardGet', 'layoutsCardGetSettings'],
    'layouts.nav.updated': ['layoutsNavGet'],
    'layouts.template.updated': ['layoutsTemplateGet', 'layoutsBoardGet'],
  },
}

export const HOST_REALTIME: readonly RealtimeContribution[] = [
  {
    id: 'core',
    realtimeInvalidations: { [JOB_PROGRESS]: [jobTargets] },
    realtimeUpdates: { [JOB_PROGRESS]: patchJob },
  },
  LAYOUTS,
]
