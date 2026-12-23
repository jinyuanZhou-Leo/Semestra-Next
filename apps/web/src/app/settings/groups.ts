import { m } from '@/paraglide/messages'
import type { Locale } from '@/paraglide/runtime'
import type {
  Message,
  SettingsGroup,
  SettingsLevel,
  SettingsSectionContribution,
} from '../extensions'

/** Navigation order of the groups within a level (M11 §5.1, §5.2). */
const GROUP_ORDER: readonly SettingsGroup[] = [
  'general',
  'grades',
  'account',
  'preferences',
  'notifications',
  'ai-models',
  'ai-usage',
  'ai-sem',
  'api-mcp',
  'calendar',
  'tasks',
  'files',
  'lms',
  'plugins',
  'data',
  'desktop',
  'about',
]

const GROUP_TITLES: Record<SettingsGroup, Message> = {
  general: m.settings_group_general,
  grades: m.settings_group_grades,
  account: m.settings_group_account,
  preferences: m.settings_group_preferences,
  notifications: m.settings_group_notifications,
  calendar: m.settings_group_calendar,
  'ai-models': m.settings_group_ai_models,
  'ai-usage': m.settings_group_ai_usage,
  'ai-sem': m.settings_group_ai_sem,
  'api-mcp': m.settings_group_api_mcp,
  tasks: m.settings_group_tasks,
  files: m.settings_group_files,
  lms: m.settings_group_lms,
  plugins: m.settings_group_plugins,
  data: m.settings_group_data,
  desktop: m.settings_group_desktop,
  about: m.settings_group_about,
}

/**
 * A group's name. The account's LMS group holds the connections themselves ("LMS accounts"); a
 * Program's and a course's hold how their courses use them ("LMS").
 */
export function groupTitle(id: SettingsGroup, level: SettingsLevel, locale?: Locale): string {
  return inLocale(
    id === 'lms' && level === 'account' ? m.settings_group_lms_account : GROUP_TITLES[id],
    locale,
  )
}

/** A message in the interface's language, or in `locale` (settings search matches both). */
export function inLocale(message: Message, locale?: Locale): string {
  if (!locale) return message()
  return (message as (inputs: object, options: { locale: Locale }) => string)({}, { locale })
}

/**
 * Group ids that links outside the app still carry, used when the level has no group by that
 * name: `ai` (the single AI page that was split), `security` (merged into Account; sign-in emails
 * already sent link to it), `ai-providers` and `ai-budget` (merged into Models and Usage), and the
 * account's `calendar` (now part of General). A `#section` in a link wins over this: see
 * `resolveGroup`.
 */
const GROUP_ALIASES: Readonly<Record<string, SettingsGroup>> = {
  ai: 'ai-models',
  security: 'account',
  'ai-providers': 'ai-models',
  'ai-budget': 'ai-usage',
  calendar: 'preferences',
}

/**
 * The group a link opens: the one holding `#section` when there is one (a section that moved to
 * another group still opens), else the named group, else what an old name became, else the first.
 * A settings search result links to one row, `#<section>.<row>`: its section decides.
 */
export function resolveGroup<G extends NavGroup>(
  groups: readonly G[],
  wanted: string | undefined,
  hash?: string,
): G | undefined {
  const section = hash?.split('.')[0]
  const named =
    groups.find((g) => g.id === wanted) ??
    (wanted ? groups.find((g) => g.id === GROUP_ALIASES[wanted]) : undefined)
  return (
    (section ? named?.sections.some((s) => s.id === section) && named : undefined) ||
    (section ? groups.find((g) => g.sections.some((s) => s.id === section)) : undefined) ||
    named ||
    groups[0]
  )
}

export function groupOf(section: SettingsSectionContribution): SettingsGroup {
  return section.group ?? 'general'
}

export type NavGroup = {
  id: SettingsGroup
  sections: SettingsSectionContribution[]
}

/** Account-level plugin sections live on the plugin's own page (M10), not in this navigation. */
export function isNavigable(section: SettingsSectionContribution): boolean {
  return !(section.level === 'account' && section.pluginId)
}

/** The sections of a level, grouped and ordered; empty groups do not appear. */
export function buildNavigation(
  sections: readonly SettingsSectionContribution[],
  level: SettingsLevel,
): NavGroup[] {
  const groups = new Map<SettingsGroup, SettingsSectionContribution[]>()
  for (const section of sections) {
    if (section.level !== level || !isNavigable(section)) continue
    const id = groupOf(section)
    groups.set(id, [...(groups.get(id) ?? []), section])
  }
  return GROUP_ORDER.filter((id) => groups.has(id)).map((id) => ({
    id,
    sections: [...(groups.get(id) ?? [])].sort((a, b) => a.order - b.order),
  }))
}

/** Headings that cluster the account settings groups in the navigation. */
export type NavCluster = 'personal' | 'ai' | 'features' | 'system'

export const CLUSTER_TITLES: Record<NavCluster, Message> = {
  personal: m.settings_cluster_personal,
  ai: m.settings_cluster_ai,
  features: m.settings_cluster_features,
  system: m.settings_cluster_system,
}

const ACCOUNT_CLUSTERS: Partial<Record<SettingsGroup, NavCluster>> = {
  account: 'personal',
  preferences: 'personal',
  notifications: 'personal',
  'ai-models': 'ai',
  'ai-usage': 'ai',
  'ai-sem': 'ai',
  'api-mcp': 'ai',
  lms: 'features',
  plugins: 'features',
  data: 'system',
  desktop: 'system',
  about: 'system',
}

/**
 * The groups of a level as runs under a heading. Only the account settings are long enough to
 * need headings; scoped levels come back as one run without one.
 */
export function clusterNavigation(
  groups: readonly NavGroup[],
  level: SettingsLevel,
): { cluster?: NavCluster; groups: NavGroup[] }[] {
  if (level !== 'account') return groups.length ? [{ groups: [...groups] }] : []
  const runs: { cluster?: NavCluster; groups: NavGroup[] }[] = []
  for (const group of groups) {
    const cluster = ACCOUNT_CLUSTERS[group.id]
    const last = runs.at(-1)
    if (last && last.cluster === cluster) last.groups.push(group)
    else runs.push({ cluster, groups: [group] })
  }
  return runs
}
