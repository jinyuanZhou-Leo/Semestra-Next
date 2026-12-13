import { Suspense } from 'react'
import { closeNewTerm, TermWizardDialog, useOpenNewTerm } from '../new-term'

/** Renders "New term" wherever it was opened from (see `new-term.ts`). */
export function NewTermHost() {
  const open = useOpenNewTerm()
  if (!open) return null
  return (
    <Suspense fallback={null}>
      <TermWizardDialog key={open.id} programId={open.programId} onClose={closeNewTerm} />
    </Suspense>
  )
}
