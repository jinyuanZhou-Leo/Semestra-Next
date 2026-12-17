import type { SettingsSearchRow } from '@/app/extensions'
import { m } from '@/paraglide/messages'
import { PURPOSE_HINTS, PURPOSE_TITLES } from '../labels'

// The rows settings search finds in this module's sections (M11 §5.2); each is the `searchId` of
// the row with the same name in the section.

/** One row per task; they show once a provider (or a model of the server) is there. */
export const models: readonly SettingsSearchRow[] = (
  Object.keys(PURPOSE_TITLES) as (keyof typeof PURPOSE_TITLES)[]
).map((purpose) => ({
  id: purpose,
  label: PURPOSE_TITLES[purpose],
  description: PURPOSE_HINTS[purpose],
  conditional: true,
}))

export const budget: readonly SettingsSearchRow[] = [
  { id: 'limit', label: m.ai_usage_limit, description: m.ai_usage_limit_description },
  { id: 'spent', label: m.ai_usage_spent, conditional: true },
]
