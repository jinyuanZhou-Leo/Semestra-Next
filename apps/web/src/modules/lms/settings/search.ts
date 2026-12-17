import type { SettingsSearchRow } from '@/app/extensions'
import { m } from '@/paraglide/messages'

// The rows settings search finds in this module's sections (M11 §5.2); each is the `searchId` of
// the row with the same name in the section. Texts that name the platform (`{provider}`) are left
// out: the index has no platform to put in.

export const programLms: readonly SettingsSearchRow[] = [
  // Until the Program has a connection.
  {
    id: 'connection',
    label: m.lms_binding_label,
    description: m.lms_binding_description,
    conditional: true,
  },
]

/** The `lms.materials` namespace form, whose rows are named by their field. */
export const materials: readonly SettingsSearchRow[] = [
  { id: 'sync', label: m.settings_lms_materials_sync_label },
  // Under "Bring in course materials", while it is on.
  { id: 'store', label: m.settings_lms_materials_store_label, conditional: true },
  {
    id: 'announcement_attachments',
    label: m.settings_lms_materials_announcement_attachments_label,
    description: m.settings_lms_materials_announcement_attachments_description,
    conditional: true,
  },
  {
    id: 'entry_folders',
    label: m.settings_lms_materials_entry_folders_label,
    description: m.settings_lms_materials_entry_folders_description,
    conditional: true,
  },
  {
    id: 'calendar_links',
    label: m.settings_lms_materials_calendar_links_label,
    description: m.settings_lms_materials_calendar_links_description,
    conditional: true,
  },
  // Once materials have come in.
  { id: 'held', label: m.lms_materials_held_label, conditional: true },
]

/** While the course is linked. */
export const courseLms: readonly SettingsSearchRow[] = [
  { id: 'sync', label: m.lms_course_sync, conditional: true },
  { id: 'materials', label: m.lms_materials_group, conditional: true },
]
