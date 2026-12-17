import type { SettingsSearchRow } from '@/app/extensions'
import { m } from '@/paraglide/messages'

// The rows settings search finds in this module's sections (M11 §5.2); each is the `searchId` of
// the row with the same name in the section.

export const exportRows: readonly SettingsSearchRow[] = [
  { id: 'files', label: m.portability_export_files },
  {
    id: 'export',
    label: m.portability_export_action_label,
    description: m.portability_export_contents,
  },
]

/** Once a backup is uploaded, how it is restored. */
export const restore: readonly SettingsSearchRow[] = [
  {
    id: 'mode',
    label: m.portability_restore_mode,
    description: m.portability_restore_mode_desc,
    options: [m.portability_restore_mode_merge, m.portability_restore_mode_replace],
    conditional: true,
  },
  {
    id: 'preferences',
    label: m.portability_restore_preferences,
    description: m.portability_restore_preferences_desc,
    conditional: true,
  },
]

export const deleteAccount: readonly SettingsSearchRow[] = [
  { id: 'delete', label: m.portability_delete_title, description: m.portability_delete_desc },
]
