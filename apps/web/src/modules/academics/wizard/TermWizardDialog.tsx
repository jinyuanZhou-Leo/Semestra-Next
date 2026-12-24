import { useRouter } from '@tanstack/react-router'
import { Check } from 'lucide-react'
import { useState } from 'react'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/ui/alert-dialog'
import { Button } from '@/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { ScrollArea } from '@/ui/scroll-area'
import { termPath } from '../paths'
import type { WizardDraft } from './draft'
import { useTermWizard, useWizardDraft } from './useTermWizard'

const PAGES = [
  { id: 'term', title: m.academics_wizard_step_basics },
  { id: 'courses', title: m.academics_wizard_step_courses },
] as const

type Props = { programId: string; onClose: () => void }

/** "New term" as a dialog over the page it was opened from (`openNewTerm`, M02 §5.6). */
export function TermWizardDialog(props: Props) {
  const draft = useWizardDraft(props.programId)
  return draft ? <WizardDialog {...props} initial={draft} /> : null
}

function WizardDialog({ programId, onClose, initial }: Props & { initial: WizardDraft }) {
  const router = useRouter()
  const [open, setOpen] = useState(true)
  const [leaving, setLeaving] = useState(false)
  const wizard = useTermWizard({
    programId,
    initial,
    onCreated: (result) => {
      setOpen(false)
      router.history.push(termPath(programId, result.term.id))
    },
  })
  const { page, busy, saving } = wizard
  const at = PAGES.findIndex((p) => p.id === page)

  // Closing with something typed asks first; the draft is already saved, so "Keep draft" only closes.
  const requestClose = () => {
    if (saving) return
    if (wizard.dirty()) setLeaving(true)
    else setOpen(false)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(shown) => !shown && requestClose()}
      onOpenChangeComplete={(shown) => !shown && onClose()}
    >
      <DialogContent className="flex h-[min(40rem,calc(100vh-4rem))] flex-col sm:max-w-3xl">
        <DialogHeader className="gap-3">
          <DialogTitle>{m.academics_term_new()}</DialogTitle>
          <PageIndicator at={at} />
        </DialogHeader>
        <ScrollArea className="-mx-1 min-h-0 flex-1 px-1">{wizard.fields}</ScrollArea>
        <DialogFooter className="items-center sm:justify-between">
          {page === 'term' ? (
            <>
              <Button variant="ghost" onClick={requestClose}>
                {m.common_cancel()}
              </Button>
              <Button onClick={wizard.next}>{m.academics_wizard_next()}</Button>
            </>
          ) : (
            <>
              <Button variant="ghost" disabled={busy} onClick={wizard.back}>
                {m.academics_wizard_back()}
              </Button>
              <div className="flex min-w-0 items-center gap-4">
                <span className="truncate text-sm text-muted-foreground">{wizard.summary}</span>
                <Button onClick={wizard.submit} disabled={busy}>
                  {saving ? m.common_saving() : m.academics_wizard_create()}
                </Button>
              </div>
            </>
          )}
        </DialogFooter>
        {wizard.confirm}
        <LeaveDialog
          open={leaving}
          onStay={() => setLeaving(false)}
          onDiscard={() => {
            setLeaving(false)
            wizard.discard()
            setOpen(false)
          }}
          onKeep={() => {
            setLeaving(false)
            setOpen(false)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}

/** Which of the wizard's pages is open. */
function PageIndicator({ at }: { at: number }) {
  return (
    <ol className="flex items-center gap-2 text-sm" aria-label={m.academics_wizard_steps()}>
      {PAGES.map(({ id, title }, index) => (
        <li
          key={id}
          className="flex items-center gap-2"
          aria-current={index === at ? 'step' : undefined}
        >
          <span
            className={cn(
              'flex size-6 items-center justify-center rounded-full text-xs',
              index < at
                ? 'bg-primary text-primary-foreground'
                : index === at
                  ? 'border-2 border-primary font-medium text-primary'
                  : 'border border-border text-muted-foreground',
            )}
          >
            {index < at ? <Check aria-hidden className="size-3.5" /> : index + 1}
          </span>
          <span className={index === at ? 'font-medium' : 'text-muted-foreground'}>{title()}</span>
          {index < PAGES.length - 1 ? (
            <span aria-hidden className="mx-1 h-px w-8 bg-border" />
          ) : null}
        </li>
      ))}
    </ol>
  )
}

/** Closing with something typed: keep the draft, discard it, or stay. */
function LeaveDialog({
  open,
  onStay,
  onDiscard,
  onKeep,
}: {
  open: boolean
  onStay: () => void
  onDiscard: () => void
  onKeep: () => void
}) {
  return (
    <AlertDialog open={open} onOpenChange={(shown) => !shown && onStay()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{m.academics_wizard_leave_title()}</AlertDialogTitle>
          <AlertDialogDescription>{m.academics_wizard_leave_description()}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel variant="ghost">{m.academics_wizard_leave_stay()}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onDiscard}>
            {m.academics_wizard_leave_discard()}
          </AlertDialogAction>
          <AlertDialogAction onClick={onKeep}>{m.academics_wizard_leave_keep()}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
