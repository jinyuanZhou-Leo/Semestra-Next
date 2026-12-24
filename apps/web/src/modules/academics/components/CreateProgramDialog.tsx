import { academicsProgramCreateMutation } from '@semestra/api-client/react-query'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { useState } from 'react'
import { toastError } from '@/lib/errors'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/ui/dialog'
import { openNewTerm } from '../new-term'
import { programPath } from '../paths'
import { putProgram } from '../cache'
import { emptyProgram } from '../program-draft'
import { invalidateAcademics } from '../queries'
import { ProgramForm, type ProgramFormValues } from './ProgramForm'

/** "New Program" from the Program switcher or the account menu; opens its term wizard next. */
export function CreateProgramDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const queryClient = useQueryClient()
  const router = useRouter()
  const create = useMutation({
    ...academicsProgramCreateMutation(),
    onError: toastError,
    onSuccess: (program) => {
      putProgram(queryClient, program)
      invalidateAcademics(queryClient)
      onOpenChange(false)
      router.history.push(programPath(program.id))
      openNewTerm(program.id)
    },
  })
  return (
    <Dialog open={open} onOpenChange={(next) => !create.isPending && onOpenChange(next)}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{m.academics_program_new()}</DialogTitle>
          <DialogDescription>{m.academics_program_new_description()}</DialogDescription>
        </DialogHeader>
        {open ? (
          <NewProgramForm pending={create.isPending} onSubmit={(body) => create.mutate({ body })} />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

/** Mounted while the dialog is open, so each opening starts empty. */
function NewProgramForm({
  pending,
  onSubmit,
}: {
  pending: boolean
  onSubmit: (body: ProgramFormValues) => void
}) {
  const [draft, setDraft] = useState(emptyProgram)
  return (
    <ProgramForm
      value={draft}
      onChange={setDraft}
      onSubmit={onSubmit}
      footer={
        <DialogFooter>
          <DialogClose render={<Button type="button" variant="outline" disabled={pending} />}>
            {m.common_cancel()}
          </DialogClose>
          <Button type="submit" disabled={pending}>
            {pending ? m.common_saving() : m.academics_program_create()}
          </Button>
        </DialogFooter>
      }
    />
  )
}
