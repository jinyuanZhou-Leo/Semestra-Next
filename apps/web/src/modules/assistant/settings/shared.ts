import type { AgentPreferencesOut, AgentToolInfo } from '@semestra/api-client'
import {
  agentPreferenceGetQueryKey,
  agentPreferenceUpdateMutation,
} from '@semestra/api-client/react-query'
import { useQueryClient } from '@tanstack/react-query'
import { cacheChange, useOptimisticMutation } from '@/app/optimistic'
import { useModules } from '@/app/registry'
import { m } from '@/paraglide/messages'

/**
 * Names for backend modules that provide tools but have no frontend module of their own (or one
 * under another id), so the lists never show a raw id like `layouts`.
 */
const BACKEND_MODULE_TITLES: Record<string, () => string> = {
  account: m.assistant_module_account,
  agent: m.assistant_module_agent,
  calendar: m.assistant_module_calendar,
  core: m.assistant_module_core,
  layouts: m.assistant_module_layouts,
}

/**
 * Tools listed under another module than the one that defines them, where that is the module a
 * user would look in: saving a chat attachment puts a file into a course.
 */
const TOOL_GROUPS: Record<string, string> = {
  'agent.attachment.save': 'files',
}

export type ToolGroup = { id: string; title: string; tools: AgentToolInfo[] }

/**
 * Tools by the module or plugin that provides them, named as the app names it: the modules with
 * the most tools first, plugins last.
 */
export function useToolGroups(tools: readonly AgentToolInfo[]): ToolGroup[] {
  const modules = useModules()
  const groups = new Map<string, ToolGroup>()
  for (const tool of tools) {
    const id = tool.plugin_id ?? TOOL_GROUPS[tool.name] ?? tool.module
    let group = groups.get(id)
    if (!group) {
      const title =
        modules.find((mod) => mod.id === id)?.name() ?? BACKEND_MODULE_TITLES[id]?.() ?? id
      group = { id, title, tools: [] }
      groups.set(id, group)
    }
    group.tools.push(tool)
  }
  const isPlugin = (group: ToolGroup) => group.tools.some((tool) => tool.plugin_id !== null)
  return [...groups.values()].toSorted(
    (a, b) => Number(isPlugin(a)) - Number(isPlugin(b)) || b.tools.length - a.tools.length,
  )
}

/**
 * Changes the assistant preferences at once. `auto_approve` is sent as the whole list, worked out
 * from the cached one, so the cache must always hold the last click: an older answer never
 * replaces it, and the changes reach the server in the order they were made.
 */
export function useUpdatePreferences() {
  const queryClient = useQueryClient()
  const queryKey = agentPreferenceGetQueryKey()
  const { mutate } = useOptimisticMutation(agentPreferenceUpdateMutation(), {
    scope: 'agent-preferences',
    changes: ({ body }) => [
      cacheChange<AgentPreferencesOut>({ queryKey, exact: true }, (current) => ({
        ...current,
        ...(body as Partial<AgentPreferencesOut>),
      })),
    ],
    onSuccess: (saved, _variables, latest) => {
      if (latest) queryClient.setQueryData(queryKey, saved)
    },
    refresh: () => void queryClient.invalidateQueries({ queryKey, exact: true }),
  })
  return (body: Partial<Pick<AgentPreferencesOut, 'auto_approve' | 'mcp_allow_destructive'>>) =>
    mutate({ body })
}
