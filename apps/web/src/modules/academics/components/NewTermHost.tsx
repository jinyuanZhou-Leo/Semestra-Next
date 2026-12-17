import { closeNewTerm, TermWizardDialog, useOpenNewTerm } from '../new-term'
import { OnDemand } from '@/components/OnDemand'

/** Renders "New term" wherever it was opened from (see `new-term.ts`). */
export function NewTermHost() {
  const open = useOpenNewTerm()
  if (!open) return null
  return (
    <OnDemand open={true} onFailed={closeNewTerm}>
      <TermWizardDialog key={open.id} programId={open.programId} onClose={closeNewTerm} />
    </OnDemand>
  )
}
