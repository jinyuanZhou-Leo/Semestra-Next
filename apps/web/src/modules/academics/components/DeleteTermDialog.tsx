import type { Term } from '@semestra/api-client'
import {
  academicsTermDeleteMutation,
  academicsTermPreviewDeleteOptions,
} from '@semestra/api-client/react-query'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { toastError } from '@/lib/errors'
import { m } from '@/paraglide/messages'
import { coursePath, programPath, termPath } from '../paths'
import { invalidateAcademics } from '../queries'
import { operation, removeFromLists } from '@/app/cache-lists'
import { termUsageText } from '../term-usage'

/** Deleting a term says first how many courses go with it, how many year-long ones stay, and
 * what of those goes with the term (their schedule there, as leaving the term would). */
export function DeleteTermDialog({
  term,
  open,
  onOpenChange,
}: {
  term: Pick<Term, 'id' | 'name' | 'program_id'>
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const queryClient = useQueryClient()
  const router = useRouter()
  const preview = useQuery({
    ...academicsTermPreviewDeleteOptions({ path: { term_id: term.id } }),
    enabled: open,
  })
  const remove = useMutation({
    ...academicsTermDeleteMutation(),
    onError: toastError,
    onSuccess: () => {
      onOpenChange(false)
      const here = router.state.location.pathname
      // Leave pages that no longer exist: the term's own, or a course deleted along with it.
      const gone = [
        termPath(term.program_id, term.id),
        ...(preview.data?.deleted_course_ids ?? []).map((id) => coursePath(term.program_id, id)),
      ]
      if (gone.some((href) => here === href || here.startsWith(`${href}/`))) {
        router.history.push(programPath(term.program_id))
      }
      removeFromLists(queryClient, operation('academicsTermList'), [term.id])
      removeFromLists(
        queryClient,
        operation('academicsCourseList'),
        preview.data?.deleted_course_ids ?? [],
      )
      invalidateAcademics(queryClient)
    },
  })
  const counts = preview.data
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={m.academics_term_delete_title({ name: term.name })}
      description={
        counts ? (
          <>
            {m.academics_term_delete_courses({ count: counts.deleted_course_count })}
            {counts.kept_course_count > 0
              ? ` ${m.academics_term_delete_kept({ count: counts.kept_course_count })}`
              : null}
            {counts.deleted.length > 0
              ? ` ${m.academics_term_delete_kept_usage({ usage: termUsageText(counts.deleted) })}`
              : null}{' '}
            {m.academics_cannot_undo()}
          </>
        ) : (
          m.common_loading()
        )
      }
      confirmLabel={m.academics_term_delete()}
      pending={remove.isPending}
      confirmDisabled={!counts}
      onConfirm={() => remove.mutate({ path: { term_id: term.id } })}
    />
  )
}
