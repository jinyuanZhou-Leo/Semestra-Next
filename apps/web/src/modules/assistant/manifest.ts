import {
  Bookmark,
  CalendarClock,
  CalendarPlus,
  KeyRound,
  ListChecks,
  MessageCircle,
  Plug,
  PlugZap,
  Trash2,
} from 'lucide-react'
import {
  accountTokenListOptions,
  agentMcpChangeListOptions,
  agentMemoryListOptions,
  agentPreferenceGetOptions,
  agentToolListOptions,
} from '@semestra/api-client/react-query'
import type { UserOut } from '@semestra/api-client'
import type { QueryClient } from '@tanstack/react-query'
import { defineModule, scopePath, preloadable } from '@/app/extensions'
import { FILE_PREVIEW_PANELS, type FilePreviewPanel } from '@/modules/files/types'
import { m } from '@/paraglide/messages'
import { MEMORY_QUERIES } from './memory'
import { assistantPage, panel } from './store'

/** Tokens and MCP are for other programs: there where they can connect (M19 §4). */
const connectable = (user: UserOut) => user.connectable

const settings = () => import('./settings/sections')
/** The rows settings search finds in the sections, loaded when the search box is focused. */
const searchRows = () => import('./settings/search')

const preferences = (_scope: unknown, queryClient: QueryClient) =>
  queryClient.ensureQueryData(agentPreferenceGetOptions())

/**
 * M12 AI 助手 (shown as Sem): the side panel (`Cmd/Ctrl + J`) and full page, confirmation cards for writes, and
 * the settings for approvals (Sem and MCP clients) and connecting MCP clients. The app shell docks the panel through
 * `assistant.Dock`.
 */
export default defineModule({
  id: 'assistant',
  kind: 'core',
  name: m.assistant_name,
  description: m.assistant_description,
  icon: MessageCircle,
  assistant: {
    open: (ctx, question) => {
      if (question) return panel.open(question)
      if (!assistantPage.isOpen()) return panel.toggle()
      // On the full page the panel is not shown: the conversation moves to it, and the user goes
      // back to where they came from.
      panel.moveHere(assistantPage.sessionId())
      ctx.navigate(
        panel.returnTo() ?? scopePath({ kind: 'program', programId: ctx.programId ?? '' }, 'today'),
      )
    },
    panel: { subscribe: panel.subscribe, isOpen: () => panel.get().open },
    page: { subscribe: assistantPage.subscribe, sessionId: assistantPage.sessionId },
    Dock: preloadable(() =>
      import('./components/AssistantDock').then((mod) => ({ default: mod.AssistantDock })),
    ),
    mobile: preloadable(() => import('./mobile/AssistantMobilePage')),
  },
  extensions: {
    // Ask Sem about the file being read, beside it (M12 §6.1).
    [FILE_PREVIEW_PANELS]: [
      {
        id: 'assistant',
        label: m.assistant_ask_about_file,
        icon: MessageCircle,
        // Files Semestra does not read (archives, videos) have nothing for Sem to read.
        accepts: (item) => item.doc_status !== 'unsupported',
        // Sem reads a file's text: it has some once a version of the file has been read (its
        // page count comes from that), also while a newer one is read again.
        unavailable: (item) =>
          item.page_count !== null
            ? null
            : item.doc_status === 'failed'
              ? m.assistant_file_unreadable
              : item.doc_status === 'none'
                ? m.assistant_file_not_indexed
                : m.assistant_file_not_read,
        Panel: preloadable(() => import('./components/FilePanel')),
      } satisfies FilePreviewPanel,
    ],
  },
  commands: [
    {
      id: 'assistant.routines',
      title: m.routines_command_open,
      keywords: ['routines', 'schedule', 'sem', '自动任务', '定时'],
      icon: CalendarClock,
      isAvailable: ({ programId }) => Boolean(programId),
      run: ({ programId, navigate }) => navigate(`/p/${programId}/assistant/routines`),
    },
    {
      id: 'assistant.routines.new',
      title: m.routines_command_new,
      keywords: ['routine', 'schedule', 'sem', '自动任务', '定时'],
      icon: CalendarPlus,
      isAvailable: ({ programId }) => Boolean(programId),
      run: ({ programId, navigate }) => navigate(`/p/${programId}/assistant/routines?new=true`),
    },
  ],
  settingsSections: [
    {
      id: 'assistant-conversation',
      level: 'account',
      group: 'ai-sem',
      title: m.assistant_settings_conversation,
      description: m.assistant_settings_conversation_description,
      icon: MessageCircle,
      order: 10,
      namespace: 'assistant',
    },
    {
      id: 'assistant-approvals',
      level: 'account',
      group: 'ai-sem',
      title: m.assistant_settings_approvals,
      description: m.assistant_settings_approvals_description,
      icon: ListChecks,
      order: 20,
      component: preloadable(() => settings().then((s) => ({ default: s.ApprovalsSection }))),
      search: () => searchRows().then((s) => s.approvals),
      prefetch: (_scope, queryClient) =>
        Promise.all([
          queryClient.ensureQueryData(agentToolListOptions()),
          preferences(_scope, queryClient),
        ]),
    },
    {
      id: 'assistant-mcp-permissions',
      level: 'account',
      group: 'api-mcp',
      shown: connectable,
      title: m.assistant_settings_mcp_permissions,
      description: m.assistant_settings_mcp_permissions_description,
      icon: PlugZap,
      order: 30,
      component: preloadable(() => settings().then((s) => ({ default: s.McpPermissionsSection }))),
      search: () => searchRows().then((s) => s.mcpPermissions),
      prefetch: preferences,
    },
    {
      id: 'assistant-memory-enabled',
      level: 'account',
      group: 'ai-sem',
      title: m.assistant_settings_memory,
      description: m.assistant_settings_memory_description,
      icon: Bookmark,
      order: 30,
      namespace: 'memory',
    },
    {
      id: 'assistant-memories',
      level: 'account',
      group: 'ai-sem',
      title: m.assistant_settings_memories,
      description: m.assistant_settings_memories_description,
      icon: Bookmark,
      order: 40,
      component: preloadable(() => settings().then((s) => ({ default: s.MemorySection }))),
      // The memories themselves are data: found by the section's title.
      search: null,
      prefetch: (_scope, queryClient) => queryClient.ensureQueryData(agentMemoryListOptions()),
    },
    {
      id: 'assistant-memory-clear',
      level: 'account',
      group: 'ai-sem',
      title: m.settings_danger_zone,
      danger: true,
      icon: Trash2,
      order: 900,
      component: preloadable(() => settings().then((s) => ({ default: s.ClearMemoriesSection }))),
      search: () => searchRows().then((s) => s.clearMemories),
    },
    {
      id: 'assistant-connections',
      level: 'account',
      group: 'api-mcp',
      shown: connectable,
      title: m.assistant_settings_connections,
      description: m.assistant_settings_connections_description,
      icon: KeyRound,
      order: 10,
      component: preloadable(() => settings().then((s) => ({ default: s.ConnectionsSection }))),
      // The user's connections: found by the section's title.
      search: null,
      prefetch: (_scope, queryClient) =>
        Promise.all([
          queryClient.ensureQueryData(accountTokenListOptions()),
          // Whether "Recent changes" shows in the header.
          queryClient.ensureQueryData(agentMcpChangeListOptions()),
        ]),
    },
    {
      id: 'assistant-mcp',
      level: 'account',
      group: 'api-mcp',
      shown: connectable,
      title: m.assistant_settings_mcp,
      description: m.assistant_settings_mcp_description,
      icon: Plug,
      order: 20,
      component: preloadable(() => settings().then((s) => ({ default: s.McpSection }))),
      search: () => searchRows().then((s) => s.mcp),
      prefetch: preferences,
    },
  ],
  // The conversation each file's preview panel shows (`assistant.file_session.<item_id>`).
  uiPrefPrefixes: ['assistant.'],
  realtimeInvalidations: {
    // A memory was written: in a conversation, by a routine or Auto Dream, or in another tab.
    'agent.memory.changed': [...MEMORY_QUERIES],
    // Sem's settings changed in another tab, or a conversation remembered an approval.
    'agent.preferences.updated': ['agentPreferenceGet'],
    // A new title. During a turn the chat already has it from the turn's events, and reading
    // the conversation again then would overwrite what is streaming in.
    'agent.session.updated': [
      (data) =>
        data.during_turn
          ? ['agentSessionList']
          : ['agentSessionList', { _id: 'agentSessionGet', path: { id: data.session_id } }],
    ],
    // A routine changed, ran or its run was opened (M12 自动任务). Deleted, its runs'
    // conversations are archived (kept, among the archived conversations).
    'agent.routine.updated': [
      (data) =>
        data.deleted
          ? ['agentRoutineList', 'agentSessionList']
          : [
              'agentRoutineList',
              { _id: 'agentRoutineGet', path: { id: data.routine_id } },
              { _id: 'agentRoutineRunList', path: { id: data.routine_id } },
            ],
    ],
    // The light-task model's new wording; deadlines and classes move on the calendar.
    'agent.suggestions.updated': ['agentSuggestionList'],
    'calendar.changed': ['agentSuggestionList'],
    'plugins.installed': ['agentToolList', 'agentSkillList'],
    'plugins.uninstalled': ['agentToolList', 'agentSkillList'],
  },
})
