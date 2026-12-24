import { isPhone } from '@/app/device'
import type { SettingsSearchRow } from '@/app/extensions'
import { m } from '@/paraglide/messages'

// The rows settings search finds in this module's sections (M11 §5.2); each is the `searchId` of
// the row with the same name in the section.

export const appearance: readonly SettingsSearchRow[] = [
  {
    id: 'theme',
    label: m.settings_theme_label,
    options: [m.settings_theme_system, m.settings_theme_light, m.settings_theme_dark],
  },
  { id: 'accent', label: m.settings_accent_label },
  {
    id: 'motion',
    label: m.settings_motion_label,
    description: m.settings_motion_description,
  },
  {
    id: 'holidays',
    label: m.settings_holiday_touches_label,
    description: m.settings_holiday_touches_description,
  },
]

export const languageTime: readonly SettingsSearchRow[] = [
  { id: 'language', label: m.settings_language_label, keywords: ['English', '简体中文'] },
  {
    id: 'time-format',
    label: m.settings_time_format_label,
    options: [m.settings_time_format_12h, m.settings_time_format_24h],
  },
  { id: 'week-start', label: m.settings_week_start_label },
]

export const start: readonly SettingsSearchRow[] = [
  {
    id: 'start-page',
    label: m.settings_start_page_label,
    description: m.settings_start_page_description,
  },
  { id: 'keep-course-tab', label: m.settings_keep_course_tab_label },
]

export const about: readonly SettingsSearchRow[] = [
  { id: 'version', label: m.settings_about_version },
  { id: 'build-time', label: m.settings_about_build_time },
  { id: 'docs', label: m.settings_about_docs, description: m.settings_about_docs_note },
  {
    id: 'tour',
    label: m.settings_about_tour,
    available: () => Promise.resolve(!isPhone()),
  },
  { id: 'source', label: m.settings_about_source, description: m.settings_about_license_note },
]
