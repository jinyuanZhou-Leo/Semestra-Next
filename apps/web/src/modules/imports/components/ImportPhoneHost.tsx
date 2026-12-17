import { useLocation, useRouter } from '@tanstack/react-router'
import { type ComponentType, useState } from 'react'
import { AppOnDemand } from '@/components/OnDemand'

export type ImportNoticeProps = { open: boolean; onClose: () => void }

/**
 * `ImportHost` on a phone (M17 §2): an import is reviewed item by item, which needs a computer,
 * so a notification's `?import=<session>` shows `Notice` (from the manifest, loaded on demand)
 * instead of the review. Closing it takes the parameter off the address; once shown, the notice
 * stays mounted so the drawer can slide away (like `assignmentHost`).
 */
export function importPhoneHost(Notice: ComponentType<ImportNoticeProps>) {
  return function ImportPhoneHost() {
    const router = useRouter()
    const { pathname, searchStr, hash } = useLocation()
    const params = new URLSearchParams(searchStr)
    const open = params.has('import')
    const [used, setUsed] = useState(false)
    if (open && !used) setUsed(true)
    if (!used) return null
    const close = () => {
      params.delete('import')
      const query = params.toString()
      router.history.replace(`${pathname}${query ? `?${query}` : ''}${hash ? `#${hash}` : ''}`)
    }
    return (
      <AppOnDemand open={open} onFailed={close}>
        <Notice open={open} onClose={close} />
      </AppOnDemand>
    )
  }
}
