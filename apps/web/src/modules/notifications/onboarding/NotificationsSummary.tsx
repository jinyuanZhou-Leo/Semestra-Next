import { Bell } from 'lucide-react'
import { SummaryIcon, SummaryRow } from '@/modules/academics/onboarding/StepFrame'
import type { OnboardingSummaryProps } from '@/modules/academics/types'
import { m } from '@/paraglide/messages'
import { useDeviceState } from '../push'

/** The notifications line of the onboarding summary: whether this browser receives them. */
export default function NotificationsSummary({ onOpen }: OnboardingSummaryProps) {
  const on = useDeviceState() === 'on'
  return (
    <SummaryRow
      media={<SummaryIcon icon={Bell} />}
      title={m.notifications_onboarding_title()}
      done={on}
      onOpen={onOpen}
    />
  )
}
