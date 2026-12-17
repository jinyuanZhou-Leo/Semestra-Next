import { useQueryClient } from '@tanstack/react-query'
import { useParams } from '@tanstack/react-router'
import { useEffect, useRef } from 'react'
import { useTodayIn } from '@/modules/schedule/time'
import { invalidateAcademics, useProgramTimezone } from './queries'

/**
 * Rendered once for the signed-in app (`overlays`). Which term is current and which week it is
 * are worked out by the server for the day it answers on, so a page left open past midnight (in
 * the Program's time zone) reads them again when the day changes.
 */
export function TermDayWatcher() {
  const programId = (useParams({ strict: false }) as { programId?: string }).programId
  return programId ? <TermDayWatch programId={programId} /> : null
}

export function TermDayWatch({ programId }: { programId: string }) {
  const queryClient = useQueryClient()
  const day = useTodayIn(useProgramTimezone(programId))
  const seen = useRef(day)
  useEffect(() => {
    // The first day read ('' until the zone is known) is not a change.
    const changed = seen.current !== '' && seen.current !== day
    seen.current = day
    if (changed) void invalidateAcademics(queryClient)
  }, [day, queryClient])
  return null
}
