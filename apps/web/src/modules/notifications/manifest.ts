import { BellRing, Moon, Smartphone, Sparkles } from 'lucide-react'
import { defineModule, preloadable } from '@/app/extensions'
import { ONBOARDING_STEPS, type OnboardingStep } from '@/modules/academics/types'
import { m } from '@/paraglide/messages'
import {
  ACTIVITY_FIELDS,
  NAMESPACE,
  QUIET_FIELDS,
  REMINDER_FIELDS,
  hiddenExcept,
} from './categories'
import { NotificationsSync } from './NotificationsSync'
import { canOffer, showMessage } from './push'

const onboardingSteps: readonly OnboardingStep[] = [
  {
    id: 'notifications.enable',
    // After the first term.
    order: 600,
    icon: BellRing,
    title: m.notifications_onboarding_title,
    description: m.notifications_onboarding_body,
    component: preloadable(() => import('./onboarding/NotificationsStep')),
    summary: preloadable(() => import('./onboarding/NotificationsSummary')),
    available: canOffer,
  },
]

const form = (fields: readonly string[]) => ({ order: fields, hidden: hiddenExcept(fields) })

/** The times only matter while quiet hours are on. */
const QUIET_TIMES = {
  when: { quiet_start: 'quiet_hours' },
  ranges: { quiet_start: { end: 'quiet_end' } },
}

/**
 * M18 通知: system notifications through Web Push. This device's subscription, what to be told
 * about (namespace `notifications`) and the onboarding step; the texts come from the server.
 */
export default defineModule({
  id: 'notifications',
  kind: 'core',
  name: m.notifications_name,
  description: m.notifications_description,
  icon: BellRing,
  settingsSections: [
    {
      id: 'notifications-device',
      level: 'account',
      group: 'notifications',
      title: m.notifications_section_device,
      icon: Smartphone,
      order: 10,
      component: preloadable(() => import('./settings/DeviceSection')),
      search: () => import('./settings/search').then((s) => s.device),
    },
    {
      id: 'notifications-reminders',
      level: 'account',
      group: 'notifications',
      title: m.notifications_section_reminders,
      icon: BellRing,
      order: 20,
      namespace: NAMESPACE,
      fields: form(REMINDER_FIELDS),
    },
    {
      id: 'notifications-activity',
      level: 'account',
      group: 'notifications',
      title: m.notifications_section_activity,
      icon: Sparkles,
      order: 30,
      namespace: NAMESPACE,
      fields: form(ACTIVITY_FIELDS),
    },
    {
      id: 'notifications-quiet',
      level: 'account',
      group: 'notifications',
      title: m.notifications_section_quiet,
      icon: Moon,
      order: 40,
      namespace: NAMESPACE,
      fields: { ...form(QUIET_FIELDS), ...QUIET_TIMES },
    },
  ],
  extensions: { [ONBOARDING_STEPS]: onboardingSteps },
  overlays: [NotificationsSync],
  // For the desktop app's window; a browser gets them through Web Push.
  realtimeUpdates: { 'notifications.message': showMessage },
})
