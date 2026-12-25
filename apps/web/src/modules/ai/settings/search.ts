import {
  aiAssignmentGetOptions,
  aiProviderListOptions,
  aiStatusGetOptions,
} from '@semestra/api-client/react-query'
import type { QueryClient } from '@tanstack/react-query'
import type { SettingsSearchRow } from '@/app/extensions'
import { m } from '@/paraglide/messages'
import { PURPOSE_HINTS, PURPOSE_TITLES } from '../labels'

// The rows settings search finds in this module's sections (M11 §5.2); each is the `searchId` of
// the row with the same name in the section.

/**
 * Whether the models section lists the task's row: once there is something to choose (a provider,
 * or a model this server runs), as `ModelsSection` decides.
 */
async function lists(purpose: string, queryClient: QueryClient): Promise<boolean> {
  const [providers, status, assignments] = await Promise.all([
    queryClient.ensureQueryData({ ...aiProviderListOptions(), retry: false }),
    queryClient.ensureQueryData({ ...aiStatusGetOptions(), retry: false }),
    queryClient.ensureQueryData({ ...aiAssignmentGetOptions(), retry: false }),
  ])
  const nothing =
    providers.items.length === 0 &&
    !status.items.some((item) => item.source === 'instance') &&
    !status.local?.length
  return !nothing && assignments.items.some((a) => a.purpose === purpose)
}

/** One row per task. */
export const models: readonly SettingsSearchRow[] = (
  Object.keys(PURPOSE_TITLES) as (keyof typeof PURPOSE_TITLES)[]
).map((purpose) => ({
  id: purpose,
  label: PURPOSE_TITLES[purpose],
  description: PURPOSE_HINTS[purpose],
  available: (_scope, queryClient) => lists(purpose, queryClient),
}))

export const budget: readonly SettingsSearchRow[] = [
  { id: 'limit', label: m.ai_usage_limit, description: m.ai_usage_limit_description },
  { id: 'spent', label: m.ai_usage_spent },
]
