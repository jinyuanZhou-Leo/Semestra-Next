import { useLocation, useNavigate, useParams, useRouter } from '@tanstack/react-router'
import { type ComponentProps, useEffect } from 'react'
import { preloadable } from '@/app/extensions'
import { finishImport, openImport, useOpenImport } from '../launcher'
import { isPastedText, pastedPage } from '../pasted'
import { useUnfinishedImports } from '../unfinished'
import type { ImportDialog as Dialog } from './ImportDialog'
import { AppOnDemand } from '@/components/OnDemand'

// The dialog (pickers, review, editors) loads the first time an import opens.
const ImportDialog = preloadable<ComponentProps<typeof Dialog>>(() =>
  import('./ImportDialog').then((mod) => ({ default: mod.ImportDialog })),
)

/**
 * `?import=<session>` (a notification's link) opens that import where it stands: text pasted into
 * a new to-do in its to-do list, the rest in the dialog.
 */
const PARAM = 'import'

/** Renders the import dialog an import source opened (an app-wide overlay, see `launcher.ts`). */
export function ImportHost() {
  const open = useOpenImport()
  const router = useRouter()
  const { pathname, searchStr, hash } = useLocation()
  const { programId } = useParams({ strict: false }) as { programId?: string }
  const navigate = useNavigate()
  const wanted = new URLSearchParams(searchStr).get(PARAM)
  const unfinished = useUnfinishedImports(wanted ? programId : undefined)
  const listed = unfinished.data || unfinished.isError
  const pasted = unfinished.data?.items.find((s) => s.id === wanted && isPastedText(s))
  useEffect(() => {
    if (!wanted || !programId || !listed) return
    if (pasted) {
      void navigate({ ...pastedPage(pasted), replace: true })
      return
    }
    const params = new URLSearchParams(searchStr)
    params.delete(PARAM)
    const query = params.toString()
    router.history.replace(`${pathname}${query ? `?${query}` : ''}${hash ? `#${hash}` : ''}`)
    void openImport({ programId, mode: 'direct', source: 'session', sessionId: wanted })
  }, [wanted, programId, listed, pasted, pathname, searchStr, hash, router, navigate])
  if (!open) return null
  return (
    <AppOnDemand open={true} onFailed={() => finishImport(null)}>
      <ImportDialog key={open.id} request={open.request} onClose={finishImport} />
    </AppOnDemand>
  )
}
