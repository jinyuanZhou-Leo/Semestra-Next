import { useRouter } from '@tanstack/react-router'
import { SettingsGroup } from '@/app/settings/rows'
import { usePhone } from '@/app/device'
import { useUiPref } from '@/app/ui-pref'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { programPath, termPath } from '../paths'
import { useTerms } from '../queries'
import { TOUR_DONE_KEY } from '../tour-done'
import type { OnboardingNav, OnboardingStep } from '../types'
import { useClearProgress } from './progress'
import { StepFrame } from './StepFrame'

/**
 * The end of onboarding: what each step set up, with a way back to the ones left out, then the
 * app. A computer opens the new term and starts the tour; a phone has neither, so it opens Today
 * (the tour waits for the first visit on a computer).
 */
export function DoneStep({
  programId,
  nav,
  steps,
  onOpen,
}: {
  programId: string
  nav: OnboardingNav
  steps: readonly OnboardingStep[]
  onOpen: (stepId: string) => void
}) {
  const router = useRouter()
  const phone = usePhone()
  const clearProgress = useClearProgress()
  const [, setTourDone] = useUiPref<boolean | null>(TOUR_DONE_KEY, null)
  const terms = useTerms(programId)
  const term = phone ? undefined : terms.data?.items[0]

  const finish = () => {
    setTourDone(false)
    // Without a term, Today: it has cards for the tour, and the sidebar offers "New term".
    const href = term ? termPath(programId, term.id) : `${programPath(programId)}/today`
    // Finished once the app is open: this screen stays as it is until then.
    void router.navigate({ href, replace: true }).then(clearProgress)
  }

  return (
    <StepFrame
      nav={nav}
      action={
        <Button onClick={finish} disabled={terms.isPending}>
          {term ? m.academics_onboarding_start() : m.academics_onboarding_start_no_term()}
        </Button>
      }
    >
      <SettingsGroup>
        {steps.flatMap(({ id, summary: Summary }) =>
          Summary ? [<Summary key={id} programId={programId} onOpen={() => onOpen(id)} />] : [],
        )}
      </SettingsGroup>
    </StepFrame>
  )
}
