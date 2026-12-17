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

export const mcpPermissions: readonly SettingsSearchRow[] = [
  {
    id: 'read',
    label: m.assistant_permissions_read,
    description: m.assistant_mcp_read_description,
  },
  {
    id: 'write',
    label: m.assistant_permissions_write,
    description: m.assistant_mcp_write_description,
  },
  {
    id: 'destructive',
    label: m.assistant_permissions_destructive,
    description: m.assistant_mcp_destructive_description,
  },
]

export const mcp: readonly SettingsSearchRow[] = [
  {
    id: 'endpoint',
    label: m.assistant_mcp_endpoint,
    description: m.assistant_mcp_endpoint_description,
  },
  {
    id: 'reference',
    label: m.assistant_mcp_reference,
    description: m.assistant_mcp_reference_description,
  },
]

export const clearMemories: readonly SettingsSearchRow[] = [
  {
    id: 'clear',
    label: m.assistant_memory_clear,
    description: m.assistant_memory_clear_description,
  },
]
