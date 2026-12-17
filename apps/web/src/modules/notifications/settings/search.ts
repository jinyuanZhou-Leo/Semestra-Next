import type { SettingsSearchRow } from '@/app/extensions'
import { m } from '@/paraglide/messages'
import { deviceState } from '../push'

// The rows settings search finds in this module's sections (M11 §5.2); each is the `searchId` of
// the row with the same name in the section.

export const device: readonly SettingsSearchRow[] = [
  {
    id: 'receive',
    label: m.notifications_device_receive,
    // In a browser that can receive notifications (installed, on iOS) and was not told no.
    available: async () => !['unsupported', 'install', 'blocked'].includes(deviceState()),
  },
]
