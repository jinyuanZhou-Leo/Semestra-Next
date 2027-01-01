import { useEffect, useState } from 'react'
import { AppOnDemand } from '@/components/OnDemand'
import { UploadsPanel } from '../on-demand'
import { uploads, useUploads } from '../uploads'

/** Shows the files being uploaded, on any page (an app-wide overlay, see `uploads.ts`). */
export function UploadsHost() {
  const any = useUploads().rows.length > 0
  const [used, setUsed] = useState(any)
  if (any && !used) setUsed(true)
  // Signed out: what was still to be sent is not for the next account.
  useEffect(() => () => uploads.reset(), [])
  if (!used) return null
  return (
    <AppOnDemand open={true} onFailed={() => setUsed(false)}>
      <UploadsPanel />
    </AppOnDemand>
  )
}
