import { agentMemoryListOptions } from '@semestra/api-client/react-query'
import type { SettingsSearchRow } from '@/app/extensions'
import { m } from '@/paraglide/messages'

// The rows settings search finds in this module's sections (M11 §5.2); each is the `searchId` of
// the row with the same name in the section.

export const approvals: readonly SettingsSearchRow[] = [
  {
    id: 'write',
    label: m.assistant_permissions_write,
    description: m.assistant_permissions_write_description,
    options: [
      m.assistant_permissions_mode_ask,
      m.assistant_permissions_mode_module,
      m.assistant_permissions_mode_auto,
    ],
  },
]

export const mcp: readonly SettingsSearchRow[] = [
  { id: 'endpoint', label: m.assistant_mcp_endpoint },
  { id: 'destructive', label: m.assistant_mcp_allow_delete },
  { id: 'reference', label: m.assistant_mcp_reference },
]

export const memories: readonly SettingsSearchRow[] = [
  {
    id: 'clear',
    label: m.assistant_memory_clear,
    available: async (_scope, queryClient) => {
      const list = await queryClient.ensureQueryData({ ...agentMemoryListOptions(), retry: false })
      return list.items.length > 0
    },
  },
]
