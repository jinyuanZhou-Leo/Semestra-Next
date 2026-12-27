import { portabilityImportGetOptions } from '@semestra/api-client/react-query'
import type { QueryClient } from '@tanstack/react-query'
import type { SettingsSearchRow } from '@/app/extensions'
import { readUiPref } from '@/app/ui-pref'
import { m } from '@/paraglide/messages'
import { RESTORE_KEY } from './keys'

// The rows settings search finds in this module's sections (M11 §5.2); each is the `searchId` of
// the row with the same name in the section.

export const exportRows: readonly SettingsSearchRow[] = [
  { id: 'files', label: m.portability_export_files },
  { id: 'keys', label: m.portability_export_keys, description: m.portability_export_keys_desc },
  {
    id: 'export',
    label: m.portability_export_action_label,
    description: m.portability_export_contents,
  },
]

/**
 * Whether a backup uploaded earlier waits to be restored (`RestoreSection` shows its form). The
 * kept value will do (`displayOnly`, like the section's `prefetch`): the backup it names is read
 * from the server right after, so search does not wait for the interface state's answer too.
 */
async function waiting(queryClient: QueryClient, withKeys = false): Promise<boolean> {
  const id = await readUiPref<string | null>(queryClient, RESTORE_KEY, { displayOnly: true })
  if (!id) return false
  const backup = await queryClient.ensureQueryData({
    ...portabilityImportGetOptions({ path: { id } }),
    retry: false,
  })
  if (withKeys && !backup.preview.include_credentials) return false
  return !(backup.status === 'importing' && backup.job_id) && backup.status !== 'imported'
}

/** Once a backup is uploaded, how it is restored. */
export const restore: readonly SettingsSearchRow[] = [
  {
    id: 'mode',
    label: m.portability_restore_mode,
    description: m.portability_restore_mode_desc,
    options: [m.portability_restore_mode_merge, m.portability_restore_mode_replace],
    available: (_scope, queryClient) => waiting(queryClient),
  },
  {
    id: 'preferences',
    label: m.portability_restore_preferences,
    description: m.portability_restore_preferences_desc,
    available: (_scope, queryClient) => waiting(queryClient),
  },
  {
    id: 'keys',
    label: m.portability_restore_keys,
    description: m.portability_restore_keys_desc,
    available: (_scope, queryClient) => waiting(queryClient, true),
  },
]

export const deleteAccount: readonly SettingsSearchRow[] = [
  { id: 'delete', label: m.portability_delete_title, description: m.portability_delete_desc },
]
