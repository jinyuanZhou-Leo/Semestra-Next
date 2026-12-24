import { lmsSyncRequest } from '@semestra/api-client'
import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'
import { desktopApp } from '@/lib/desktop'
import { syncSummaryOptions, useProgramId } from './status'

/**
 * Opening a Program asks for a sync of its courses not synced in the last half hour (M09 §4.4),
 * rendered once for the signed-in app (`overlays`). So does the computer waking up with the
 * desktop app open: nothing was synced while it slept. What the sync finds shows on its status
 * line, not in a toast.
 */
export function SyncOnOpen() {
  const programId = useProgramId()
  // A Program without a platform has nothing to sync: no request for it.
  const bound = Boolean(useQuery(syncSummaryOptions(programId)).data?.provider)
  useEffect(() => {
    if (!programId || !bound) return
    const sync = () =>
      void lmsSyncRequest({ path: { program_id: programId }, body: {} }).catch(() => undefined)
    sync()
    const stop = desktopApp()?.onWake?.(() => {
      if (navigator.onLine) sync()
      else window.addEventListener('online', sync, { once: true })
    })
    return () => {
      stop?.()
      window.removeEventListener('online', sync)
    }
  }, [programId, bound])
  return null
}
