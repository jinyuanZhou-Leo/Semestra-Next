import { coreJobGetOptions, coreJobListOptions } from '@semestra/api-client/react-query'
import { useQueries, useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'
import { desktopApp } from '@/lib/desktop'
import { readingProgress } from '@/modules/imports/state'
import { isReading } from '@/modules/imports/status'
import { useUnfinishedImports } from '@/modules/imports/unfinished'

/**
 * Tells the desktop app how far the work is that the sidebar's status lines show with a
 * percentage: imports being read and the jobs the user started (a model's download, an export).
 * The app shows it on its icon, for a user who went on to something else (M19 §6).
 */
export function IconProgress({ programId }: { programId: string }) {
  const jobs = useQuery(coreJobListOptions({ query: { limit: 20, with_active: true } })).data?.items
  const imports = (useUnfinishedImports(programId).data?.items ?? []).filter(
    (session) => isReading(session) && session.job_id,
  )
  const reads = useQueries({
    queries: imports.map(({ job_id }) => coreJobGetOptions({ path: { job_id: job_id! } })),
    combine: (results) => results.map(({ data }) => data),
  })
  const shares = [
    ...(jobs ?? []).map((job) => (job.status === 'running' ? job.progress : null)),
    ...reads.map((job, i) =>
      job?.status === 'running' ? readingProgress(imports[i]!, job.progress) : null,
    ),
  ].filter((share) => share !== null)
  const progress =
    shares.length > 0
      ? Math.round(shares.reduce((sum, share) => sum + share, 0) / shares.length)
      : null
  useEffect(() => {
    void desktopApp()?.setProgress?.(progress === null ? null : progress / 100)
  }, [progress])
  // The page of another Program, or none, says its own.
  useEffect(() => () => void desktopApp()?.setProgress?.(null), [])
  return null
}
