import { TermWizard } from './TermWizard'

/** "New term" as a dialog over the page it was opened from (`openNewTerm`, M02 §5.6). */
export function TermWizardDialog({
  programId,
  onClose,
}: {
  programId: string
  onClose: () => void
}) {
  return <TermWizard programId={programId} frame="dialog" onClose={onClose} />
}
