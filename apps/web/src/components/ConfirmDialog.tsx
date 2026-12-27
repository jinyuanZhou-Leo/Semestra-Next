import type { ComponentProps, ReactNode } from 'react'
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

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Called when opening or closing has finished: clear what it was about here (`useDialogTarget`). */
  onOpenChangeComplete?: (open: boolean) => void
  title: string
  /** Left out when the title says it all. */
  description?: ReactNode
  confirmLabel: string
  pending?: boolean
  /** Keeps the confirm button off, e.g. until what will be deleted is known. */
  confirmDisabled?: boolean
  /**
   * Controls that sit under the description. Kept out of `AlertDialogDescription`,
   * which renders a paragraph.
   */
  extra?: ReactNode
  /** Where the focus goes once it has closed, when not back to where it was. */
  finalFocus?: ComponentProps<typeof AlertDialogContent>['finalFocus']
  onConfirm: () => void
}

/** Second confirmation for destructive actions (M00 §4.8). Locks while the action runs. */
export function ConfirmDialog({
  open,
  onOpenChange,
  onOpenChangeComplete,
  title,
  description,
  confirmLabel,
  pending,
  confirmDisabled,
  extra,
  finalFocus,
  onConfirm,
}: Props) {
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => !pending && onOpenChange(next)}
      onOpenChangeComplete={onOpenChangeComplete}
    >
      <AlertDialogContent finalFocus={finalFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          {description ? <AlertDialogDescription>{description}</AlertDialogDescription> : null}
        </AlertDialogHeader>
        {extra}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{m.common_cancel()}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending || confirmDisabled}
            onClick={onConfirm}
          >
            {pending ? m.common_loading() : confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
