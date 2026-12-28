import { preloadableNamed } from '@/app/extensions'

/** Asked for when exporting with API keys and LMS sign-ins. */
export const BackupPasswordDialog = preloadableNamed(
  () => import('./BackupPasswordDialog'),
  'BackupPasswordDialog',
)
