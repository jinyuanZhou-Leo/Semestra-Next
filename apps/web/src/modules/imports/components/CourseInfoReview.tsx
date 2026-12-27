import type { ImportSessionDetail } from '@semestra/api-client'
import { ArrowDown } from 'lucide-react'
import { toast } from 'sonner'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { DialogFooter } from '@/ui/dialog'
import { unsureFields } from '../labels'
import { useSessionActions } from '../queries'
import { PatchEditor } from './ItemEditor'

/**
 * The review of a course settings "Read from a file" (M08 §6.1): the changed fields, old → new,
 * each to tick. Applying is the confirmation; nothing is written before. Closing keeps it waiting
 * for review like any import; "Discard" ends it.
 */
export function CourseInfoReview({
  session,
  onDone,
}: {
  session: ImportSessionDetail
  onDone: (session: ImportSessionDetail | null) => void
}) {
  const actions = useSessionActions(session.id)
  const patch = session.items.find((i) => i.type === 'course_patch')
  // With every change left out there is nothing to apply (closing or discarding ends it).
  const ticked =
    patch && 'changes' in patch.data
      ? Object.values(patch.data.changes).some((change) => change.apply !== false)
      : false
  const busy = actions.committing || actions.discarding
  const unsure = patch ? unsureFields(patch).length : 0
  const showUnsure = () =>
    document.querySelector('[data-unsure]')?.scrollIntoView({ block: 'start', behavior: 'smooth' })

  const apply = async () => {
    const result = await actions.commit()
    if (!result) return
    toast.success(m.imports_course_info_applied())
    onDone(result.session)
  }
  const drop = () =>
    void actions.discard().then((done) => {
      if (done) onDone(null)
    })

  return (
    <>
      {patch ? (
        <div className="min-h-0 overflow-y-auto">
          <PatchEditor item={patch} editable={!busy} />
        </div>
      ) : null}
      <DialogFooter>
        <Button variant="destructive" className="mr-auto" disabled={busy} onClick={drop}>
          {m.imports_discard()}
        </Button>
        {unsure > 0 ? (
          <Button variant="link" className="px-1 text-warning" onClick={showUnsure}>
            {m.imports_needs_check({ count: unsure })}
            <ArrowDown aria-hidden />
          </Button>
        ) : null}
        <Button disabled={busy || !ticked} onClick={() => void apply()}>
          {m.imports_course_info_apply()}
        </Button>
      </DialogFooter>
    </>
  )
}
