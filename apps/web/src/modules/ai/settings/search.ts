import {
  aiAssignmentGetOptions,
  aiProviderListOptions,
  aiStatusGetOptions,
} from '@semestra/api-client/react-query'
import type { QueryClient } from '@tanstack/react-query'
import type { SettingsSearchRow } from '@/app/extensions'
import { desktopApp } from '@/lib/desktop'
import { m } from '@/paraglide/messages'
import { LOCAL_MODELS, PURPOSE_HINTS, PURPOSE_TITLES } from '../labels'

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
export const models: readonly SettingsSearchRow[] = [
  ...(Object.keys(PURPOSE_TITLES) as (keyof typeof PURPOSE_TITLES)[]).map(
    (purpose): SettingsSearchRow => ({
      id: purpose,
      label: PURPOSE_TITLES[purpose],
      description: PURPOSE_HINTS[purpose],
      available: (_scope, queryClient) => lists(purpose, queryClient),
    }),
  ),
  {
    id: 'max-output',
    label: m.ai_models_max_output,
    description: m.ai_models_max_output_hint,
    // There with any task's row.
    available: (_scope, queryClient) => lists('chat', queryClient),
  },
]

const runsModels = async (queryClient: QueryClient) => {
  const status = await queryClient.ensureQueryData({ ...aiStatusGetOptions(), retry: false })
  return (status.local ?? []).length > 0
}

/** Whether Semestra can run models itself here: in the desktop app, or on a server set up to. */
export const hasLocalModels = async (queryClient: QueryClient) =>
  desktopApp() !== undefined || runsModels(queryClient)

export const localModels: readonly SettingsSearchRow[] = [
  {
    id: 'on-this-computer',
    label: m.desktop_local_ai_use,
    description: m.desktop_local_ai_description,
    available: async () => desktopApp() !== undefined,
  },
  {
    id: 'downloaded',
    label: m.ai_local_models_downloaded,
    options: Object.values(LOCAL_MODELS).map((model) => () => model.product),
    available: (_scope, queryClient) => runsModels(queryClient),
  },
]

export const budget: readonly SettingsSearchRow[] = [
  { id: 'limit', label: m.ai_usage_limit, description: m.ai_usage_limit_description },
  { id: 'spent', label: m.ai_usage_spent },
]
