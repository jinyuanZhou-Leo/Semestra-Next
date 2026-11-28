import { useLocation, useRouter } from '@tanstack/react-router'
import { type ComponentType, Suspense } from 'react'

export type ImportNoticeProps = { open: boolean; onClose: () => void }

/**
 * `ImportHost` on a phone (M17 §2): an import is reviewed item by item, which needs a computer,
 * so a notification's `?import=<session>` shows `Notice` (from the manifest, loaded on demand)
 * instead of the review. Closing it takes the parameter off the address.
 */
export function importPhoneHost(Notice: ComponentType<ImportNoticeProps>) {
  return function ImportPhoneHost() {
    const router = useRouter()
    const { pathname, searchStr, hash } = useLocation()
    const params = new URLSearchParams(searchStr)
    if (!params.has('import')) return null
    const close = () => {
      params.delete('import')
      const query = params.toString()
      router.history.replace(`${pathname}${query ? `?${query}` : ''}${hash ? `#${hash}` : ''}`)
    }
    return (
      <Suspense fallback={null}>
        <Notice open onClose={close} />
      </Suspense>
    )
  }
}
